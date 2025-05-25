import typing

import pydantic


class SwaggerBase(pydantic.BaseModel):
    class Config:
        populate_by_name = True


T = typing.TypeVar("T")


class ErrorResponse(SwaggerBase, typing.Generic[T]):
    ok: typing.Literal[False] = False
    error: T


class NotFoundResponse(SwaggerBase):
    type: str
    message: str


class Generic404Response(ErrorResponse[NotFoundResponse]):
    pass
