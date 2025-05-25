import typing

import app.api.schemas as api_schemas
import app.brand.schemas as brand_schemas
from app.exceptions import AppHTTPException, NotFoundError


class BrandException(AppHTTPException):
    pass


class BrandNotFoundError(NotFoundError, BrandException):
    object_type: str = "brand"
    object_name: str = "Brand"


class BrandValidationErrorResponse(api_schemas.SwaggerBase):
    type: typing.Literal["validation_errors"] = "validation_errors"
    message: str
    errors: list[brand_schemas.BrandValidationError]


class BrandValidationError(BrandException):
    def __init__(
        self, brand_name: str, errors: list[brand_schemas.BrandValidationError]
    ):
        validation_model = BrandValidationErrorResponse(
            message=f"Validation failed for brand: {brand_name}",
            errors=errors,
        )

        super().__init__(
            status_code=400,
            error=validation_model.model_dump(mode="json"),
        )
