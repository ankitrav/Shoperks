import typing

import fastapi
import fastapi.encoders
import fastapi.utils

import app.api.schemas as api_schemas


class AppHTTPException(fastapi.HTTPException):
    def __init__(
        self,
        status_code: int,
        detail: typing.Any = None,
        headers: dict[str, str] = None,
        error: typing.Any = None,
    ):
        super().__init__(status_code, detail, headers)
        self.error = error


async def handle_app_exception(_: fastapi.Request, exception: AppHTTPException):
    headers = getattr(exception, "headers", None)
    if not fastapi.utils.is_body_allowed_for_status_code(exception.status_code):
        return fastapi.responses.Response(
            status_code=exception.status_code, headers=headers
        )

    content = {"ok": False}
    if exception.error is not None:
        content["error"] = exception.error
    elif exception.detail is not None:
        content["detail"] = exception.detail

    return fastapi.responses.JSONResponse(
        status_code=exception.status_code,
        headers=headers,
        content=fastapi.encoders.jsonable_encoder(content),
    )


def install_app_exception_handlers(app: fastapi.FastAPI):
    app.add_exception_handler(AppHTTPException, handle_app_exception)


class NotFoundError(AppHTTPException):
    object_type: str = "object"
    object_name: str = "Object"

    def _process_kwargs(self, kwargs: dict[str, str | None]) -> str:
        filter_pairs = {
            key: str(value) for key, value in kwargs.items() if value is not None
        }
        filter_pairs_str = ", ".join(
            [f"{key}={value}" for key, value in filter_pairs.items()]
        )
        if filter_pairs_str:
            return f"[{filter_pairs_str}]"
        else:
            return ""

    def __init__(self, **kwargs):
        message = f"{self.object_name} not found"

        processed_kwargs_str = self._process_kwargs(kwargs)
        if processed_kwargs_str:
            message += f" {processed_kwargs_str}"

        not_found_response = api_schemas.NotFoundResponse(
            type=self.object_type, message=message
        )

        super().__init__(
            status_code=404, error=not_found_response.model_dump(mode="json")
        )
