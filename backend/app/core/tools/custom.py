"""Пользовательские инструменты (Custom Tools).

Позволяет продвинутым пользователям регистрировать собственные инструменты
на SQL или Python без правки кода и без перезапуска бэкенда.
"""

from __future__ import annotations

import ast
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, create_model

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


def make_custom_args_model(tool_name: str, arguments: list[ArgumentDef]) -> type[ToolArgs]:
    """Динамически построить Pydantic-модель ToolArgs для пользовательского тула."""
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
            ast.parse(code)
        except SyntaxError as exc:
            raise ValueError(
                f"Синтаксическая ошибка в коде Python: {exc.msg} (строка {exc.lineno})"
            ) from exc

    elif implementation_type == "sql":
        # Проверяем наличие плейсхолдера таблицы
        text = code.strip()
        if (
            "{input_table}" not in text
            and "$input_table" not in text
            and "FROM" not in text.upper()
        ):
            raise ValueError(
                "SQL-шаблон должен содержать плейсхолдер {input_table} для входной таблицы."
            )


def format_sql_template(
    template: str,
    input_table: str,
    args_dict: dict[str, Any],
    arguments_def: list[ArgumentDef],
) -> str:
    """Подставить входную таблицу и аргументы в SQL-шаблон."""
    arg_type_map = {arg.name: arg.type for arg in arguments_def}
    replacements: dict[str, str] = {
        "{input_table}": identifier(input_table),
        "$input_table": identifier(input_table),
    }

    for key, value in args_dict.items():
        arg_type = arg_type_map.get(key, "str")
        if value is None:
            formatted = "NULL"
        elif arg_type == "column":
            formatted = identifier(str(value))
        elif arg_type == "list[column]":
            if isinstance(value, list):
                formatted = ", ".join(identifier(str(v)) for v in value)
            else:
                formatted = identifier(str(value))
        elif arg_type in ("int", "float"):
            formatted = str(value)
        elif arg_type == "bool":
            formatted = "TRUE" if value else "FALSE"
        else:
            formatted = literal(value)

        replacements[f"{{{key}}}"] = formatted
        replacements[f"${key}"] = formatted

    query = template
    for placeholder, val in replacements.items():
        query = query.replace(placeholder, val)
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
            # Fallback для окружений без установленного Node/Pyodide (например, локальная разработка/тесты)
            import pandas as pd

            records = db.query(f"SELECT * FROM {identifier(input_table)}")
            df = pd.DataFrame(records)
            local_scope = {"df": df, "pd": pd, **args_dict}
            exec(full_code, {"__builtins__": __builtins__}, local_scope)  # noqa: S102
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
