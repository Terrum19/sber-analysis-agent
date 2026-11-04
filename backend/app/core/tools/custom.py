"""Пользовательские инструменты (Custom Tools).

Позволяет продвинутым пользователям регистрировать собственные инструменты
на SQL или Python без правки кода и без перезапуска бэкенда.
"""

from __future__ import annotations

import ast
import keyword
import re
from typing import Any, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    create_model,
    field_validator,
    model_validator,
)

from app.config import settings
from app.core.sandbox.codegen_runner import sql_literal
from app.core.sandbox.wasm_runtime import INPUT_FILE, RESULT_FILE, WASMSandbox
from app.core.tools.base import (
    BaseTool,
    Ident,
    ToolArgs,
    identifier,
    literal,
)
from app.core.tools.registry import BUILTIN_TOOL_NAMES

TOOL_NAME_REGEX = re.compile(r"^[a-z][a-z0-9_]{1,63}$")

DISALLOWED_PYTHON_MODULES = frozenset(
    {
        "os",
        "sys",
        "subprocess",
        "shutil",
        "importlib",
        "socket",
        "urllib",
        "requests",
        "httpx",
        "ctypes",
        "posix",
        "pty",
        "pathlib",
        "tempfile",
    }
)

DISALLOWED_PYTHON_CALLS = frozenset(
    {
        "eval",
        "exec",
        "open",
        "__import__",
        "compile",
        "getattr",
        "setattr",
        "delattr",
        "globals",
        "locals",
        "vars",
        "input",
    }
)

DISALLOWED_PYTHON_ATTRS = frozenset(
    {
        "__subclasses__",
        "__globals__",
        "__code__",
        "__builtins__",
        "__closure__",
        "__bases__",
        "__mro__",
    }
)

FORBIDDEN_SQL_REGEX = re.compile(
    r"\b(DROP|ALTER|TRUNCATE|DELETE|INSERT|UPDATE|ATTACH|DETACH|COPY|INSTALL|LOAD|CREATE|VACUUM|PRAGMA)\b",
    re.IGNORECASE,
)

ArgumentType = Literal["column", "str", "int", "float", "bool", "list[column]"]

TYPE_MAP: dict[str, Any] = {
    "column": Ident,
    "str": str,
    "int": int,
    "float": float,
    "bool": bool,
    "list[column]": list[Ident],
}


class ArgumentDef(BaseModel):
    """Описание одного аргумента пользовательского инструмента."""

    model_config = ConfigDict(extra="forbid")

    name: str
    type: ArgumentType = "str"
    description: str = ""
    required: bool = True
    default: Any | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        if not isinstance(v, str) or not v.isidentifier() or keyword.iskeyword(v):
            raise ValueError(
                f"Имя аргумента '{v}' должно быть валидным идентификатором Python и не быть ключевым словом."
            )
        return v

    @model_validator(mode="after")
    def validate_default(self) -> Self:
        if self.default is None:
            return self
        val = self.default
        t = self.type
        if t == "int":
            if isinstance(val, bool) or not isinstance(val, int):
                raise ValueError(
                    f"Дефолтное значение для типа 'int' должно быть целым числом, получено {val!r}"
                )
        elif t == "float":
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError(
                    f"Дефолтное значение для типа 'float' должно быть числом, получено {val!r}"
                )
        elif t == "bool":
            if not isinstance(val, bool):
                raise ValueError(
                    f"Дефолтное значение для типа 'bool' должно быть True/False, получено {val!r}"
                )
        elif t in ("str", "column"):
            if not isinstance(val, str):
                raise ValueError(
                    f"Дефолтное значение для типа '{t}' должно быть строкой, получено {val!r}"
                )
        elif t == "list[column]" and (
            not isinstance(val, list) or not all(isinstance(x, str) for x in val)
        ):
            raise ValueError(
                f"Дефолтное значение для 'list[column]' должно быть списком строк, получено {val!r}"
            )
        return self


def make_custom_args_model(tool_name: str, arguments: list[ArgumentDef]) -> type[ToolArgs]:
    """Динамически построить Pydantic-модель ToolArgs для пользовательского тула."""
    names = [arg.name for arg in arguments]
    if len(names) != len(set(names)):
        raise ValueError(
            f"Имена аргументов инструмента должны быть уникальными (получено: {names})"
        )

    fields: dict[str, Any] = {}
    for arg in arguments:
        py_type = TYPE_MAP.get(arg.type, str)
        if arg.required:
            field_def = Field(..., description=arg.description)
        else:
            field_def = Field(default=arg.default, description=arg.description)
        fields[arg.name] = (py_type, field_def)

    # Уникальное имя модели для предотвращения коллизий в реестре Pydantic
    model_name = f"CustomArgs_{tool_name}"
    return create_model(model_name, __base__=ToolArgs, **fields)


def validate_tool_name(name: str) -> None:
    """Проверить корректность имени тула и отсутствие конфликтов."""
    if not isinstance(name, str) or not TOOL_NAME_REGEX.match(name):
        raise ValueError(
            f"Некорректное имя инструмента '{name}'. "
            "Имя должно начинаться со строчной латинской буквы, содержать только строчные латинские буквы, "
            "цифры и знаки подчёркивания, длиной от 2 до 64 символов."
        )
    if name in BUILTIN_TOOL_NAMES:
        raise ValueError(
            f"Инструмент с именем '{name}' уже встроен в платформу и не может быть перезаписан."
        )


def validate_risk_confirmed(risk_confirmed: bool) -> None:
    """Проверить подтверждение рисков пользователем."""
    if not risk_confirmed:
        raise ValueError(
            "Необходимо подтвердить понимание рисков использования пользовательского инструмента."
        )


def validate_safe_python_ast(tree: ast.AST) -> None:
    """Проверить AST Python-кода на наличие опасных вызовов и импортов.

    ВАЖНОЕ ПРИМЕЧАНИЕ О МОДЕЛИ БЕЗОПАСНОСТИ:
    Данная проверка является входным фильтром синтаксиса и защитой от грубых ошибок.
    Настоящим барьером изоляции (security boundary) является рантайм WASM/Pyodide
    (WASMSandbox) с ограничением памяти и отсутствием системного доступа к хосту.
    Режим fallback без песочницы (ALLOW_UNSAFE_PYTHON_FALLBACK) допускается исключительно
    для локальной доверенной разработки.
    """
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root_mod = alias.name.split(".")[0]
                if root_mod in DISALLOWED_PYTHON_MODULES:
                    raise ValueError(
                        f"Импорт модуля '{alias.name}' запрещён в пользовательском коде в целях безопасности."
                    )
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                root_mod = node.module.split(".")[0]
                if root_mod in DISALLOWED_PYTHON_MODULES:
                    raise ValueError(
                        f"Импорт из модуля '{node.module}' запрещён в пользовательском коде в целях безопасности."
                    )
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in DISALLOWED_PYTHON_CALLS
        ):
            raise ValueError(
                f"Вызов функции '{node.func.id}()' запрещён в пользовательском коде в целях безопасности."
            )
        elif isinstance(node, ast.Attribute) and node.attr in DISALLOWED_PYTHON_ATTRS:
            raise ValueError(
                f"Доступ к специальному атрибуту '{node.attr}' запрещён в пользовательском коде в целях безопасности."
            )


def validate_code_syntax(
    implementation_type: Literal["sql", "python"],
    code: str,
    arguments: list[ArgumentDef] | None = None,
) -> None:
    """Синтаксическая проверка кода SQL или Python."""
    if not code or not code.strip():
        raise ValueError("Код инструмента не может быть пустым.")

    if implementation_type == "python":
        try:
            tree = ast.parse(code)
        except SyntaxError as exc:
            raise ValueError(
                f"Синтаксическая ошибка в коде Python: {exc.msg} (строка {exc.lineno})"
            ) from exc
        validate_safe_python_ast(tree)

    elif implementation_type == "sql":
        text = code.strip()

        # 1. Запрет множественных запросов
        statements = [s.strip() for s in text.split(";") if s.strip()]
        if len(statements) > 1:
            raise ValueError(
                "SQL-инструмент должен содержать только один запрос (множественные запросы через ';' запрещены)."
            )

        # 2. Запрет деструктивных и административных операций
        # Вырезаем комментарии (-- и /* */) и строковые литералы, чтобы ключевые слова внутри
        # комментариев или значений (напр. WHERE val = 'DROP') не приводили к ложным срабатываниям.
        text_clean = re.sub(r"--[^\n]*", "", text)
        text_clean = re.sub(r"/\*[\s\S]*?\*/", "", text_clean)
        text_clean = re.sub(r"'(''|[^'])*'", "''", text_clean)
        forbidden_match = FORBIDDEN_SQL_REGEX.search(text_clean)
        if forbidden_match:
            raise ValueError(
                f"Недопустимая операция '{forbidden_match.group(0).upper()}' в SQL-инструменте. "
                "Разрешены только запросы на выборку данных (SELECT/WITH)."
            )

        # 3. Проверка на SELECT или WITH в начале
        upper_start = text.upper()
        if not upper_start.startswith(("SELECT", "WITH")):
            raise ValueError("SQL-запрос должен начинаться с SELECT или WITH.")

        # 4. Проверяем наличие плейсхолдера таблицы
        if "{input_table}" not in text and "$input_table" not in text:
            raise ValueError(
                "SQL-шаблон должен содержать плейсхолдер {input_table} или $input_table для входной таблицы."
            )

        # 5. Проверяем соответствие плейсхолдеров аргументов
        if arguments is not None:
            arg_names = {a.name for a in arguments}
            found = re.findall(r"\{([a-zA-Z_][a-zA-Z0-9_]*)\}|\$([a-zA-Z_][a-zA-Z0-9_]*)\b", text)
            unresolved = {m[0] or m[1] for m in found if (m[0] or m[1]) != "input_table"}
            diff = unresolved - arg_names
            if diff:
                raise ValueError(
                    f"В SQL-шаблоне используются необъявленные аргументы: {', '.join(sorted(diff))}"
                )


def format_sql_template(
    template: str,
    input_table: str,
    args_dict: dict[str, Any],
    arguments_def: list[ArgumentDef],
) -> str:
    """Подставить входную таблицу и аргументы в SQL-шаблон с защитой от коллизий."""
    # 1. Замена input_table
    query = re.sub(r"\{input_table\}|\$input_table\b", identifier(input_table), template)

    # 2. Сортируем аргументы по убыванию длины имени, чтобы длинные плейсхолдеры заменялись раньше
    sorted_args = sorted(arguments_def, key=lambda a: len(a.name), reverse=True)
    for arg in sorted_args:
        key = arg.name
        value = args_dict.get(key, arg.default)
        if value is None:
            formatted = "NULL"
        elif arg.type == "column":
            formatted = identifier(str(value))
        elif arg.type == "list[column]":
            if isinstance(value, list):
                if not value:
                    raise ValueError(f"Список колонок для аргумента '{key}' не может быть пустым.")
                formatted = ", ".join(identifier(str(v)) for v in value)
            else:
                formatted = identifier(str(value))
        elif arg.type in ("int", "float"):
            formatted = str(value)
        elif arg.type == "bool":
            formatted = "TRUE" if value else "FALSE"
        else:
            formatted = literal(value)

        # Подстановка строго по границам плейсхолдера: {name} или $name\b
        pattern = re.compile(r"\{" + re.escape(key) + r"\}|\$" + re.escape(key) + r"\b")
        query = pattern.sub(lambda _, v=formatted: v, query)

    # 3. Проверяем на наличие неизвестных / незаполненных плейсхолдеров
    remaining = re.findall(r"\{([a-zA-Z_][a-zA-Z0-9_]*)\}|\$([a-zA-Z_][a-zA-Z0-9_]*)\b", query)
    unresolved = [m[0] or m[1] for m in remaining if (m[0] or m[1]) != "input_table"]
    if unresolved:
        raise ValueError(
            f"В SQL-шаблоне обнаружены незаполненные или неизвестные плейсхолдеры: {', '.join(sorted(set(unresolved)))}"
        )

    return query


class CustomTool(BaseTool):
    """Пользовательский инструмент на базе SQL-шаблона или Python-кода."""

    is_custom: bool = True

    def __init__(
        self,
        name: str,
        description: str,
        code: str,
        implementation_type: Literal["sql", "python"] = "sql",
        kind: Literal["transform", "analysis", "lookup"] = "transform",
        return_type: str = "table",
        arguments: list[ArgumentDef] | None = None,
        enabled: bool = True,
    ) -> None:
        self.name = name
        self.description = description
        self.code = code
        self.implementation_type = implementation_type
        self.kind = kind
        self.return_type = return_type
        self.arguments_def = list(arguments or [])
        self._enabled = enabled
        self.Args = make_custom_args_model(name, self.arguments_def)

    def enabled(self) -> bool:
        return self._enabled

    def set_enabled(self, val: bool) -> None:
        self._enabled = val

    def execute(self, db, input_table: str, args: Any) -> str:
        """Выполнить пользовательский инструмент."""
        args_dict = args.model_dump() if hasattr(args, "model_dump") else dict(args)

        if self.implementation_type == "sql":
            return self._execute_sql(db, input_table, args_dict)
        elif self.implementation_type == "python":
            return self._execute_python(db, input_table, args_dict)
        else:
            raise ValueError(f"Неизвестный тип реализации: {self.implementation_type}")

    def _execute_sql(self, db, input_table: str, args_dict: dict[str, Any]) -> str:
        sql = format_sql_template(self.code, input_table, args_dict, self.arguments_def)
        return db.save_step_result(input_table, sql, code=sql, language="sql")

    def _execute_python(self, db, input_table: str, args_dict: dict[str, Any]) -> str:
        # Формируем код с инъекцией переменных аргументов
        injected_vars = []
        for key, val in args_dict.items():
            injected_vars.append(f"{key} = {val!r}")
        preamble = "\n".join(injected_vars)
        if preamble:
            full_code = f"{preamble}\n\n{self.code}"
        else:
            full_code = self.code

        sandbox = WASMSandbox()
        if sandbox.available():
            wrap = (
                "\nif not hasattr(result, 'columns') and not "
                "(isinstance(result, list) and result and all(isinstance(row, dict) for row in result)):\n"
                "    result = {'value': result if isinstance(result, list) else [result]}\n"
            )
            exec_code = full_code + wrap
            with sandbox.workspace() as workdir:
                with db.lock:
                    db.execute(
                        f"COPY (SELECT * FROM {identifier(input_table)}) TO "
                        f"{sql_literal(str(workdir / INPUT_FILE))} (HEADER)"
                    )
                sandbox.run(exec_code, workdir)
                res_path = sql_literal(str(workdir / RESULT_FILE))
                return db.save_step_result(
                    input_table,
                    f"SELECT * FROM read_csv_auto({res_path})",
                    code=full_code,
                    language="python",
                )
        else:
            if not settings.allow_unsafe_python_fallback:
                raise RuntimeError(
                    "Изолированная песочница WASM недоступна. "
                    "Выполнение пользовательского Python-кода заблокировано в целях безопасности. "
                    "Для безопасного запуска Python-инструментов установите рантайм Pyodide."
                )

            # Проверяем безопасность AST перед вызовом fallback
            parsed_ast = ast.parse(full_code)
            validate_safe_python_ast(parsed_ast)

            # Fallback для доверенной локальной разработки (при явном ALLOW_UNSAFE_PYTHON_FALLBACK=true)
            import pandas as pd

            records = db.query(f"SELECT * FROM {identifier(input_table)}")
            df = pd.DataFrame(records)
            local_scope = {"df": df, "pd": pd, **args_dict}
            exec(self.code, {"__builtins__": __builtins__}, local_scope)  # noqa: S102
            result = local_scope.get("result")
            if result is None:
                raise ValueError("Python-код должен присвоить результат переменной 'result'")
            if hasattr(result, "to_dict"):
                res_records = result.to_dict(orient="records")
            elif isinstance(result, list):
                res_records = result
            else:
                res_records = [{"value": result}]

            # Сохраняем результат в DuckDB через временную таблицу
            if not res_records:
                # Пустой результат
                temp_df = pd.DataFrame([{"result": "empty"}])
            else:
                temp_df = pd.DataFrame(res_records)

            with db.lock:
                db._con.register("_temp_py_df", temp_df)
                try:
                    return db.save_step_result(
                        input_table,
                        "SELECT * FROM _temp_py_df",
                        code=full_code,
                        language="python",
                    )
                finally:
                    db._con.unregister("_temp_py_df")
