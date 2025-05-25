import typing

import pydantic

import app.api.schemas as api_schemas
import app.brand.enums as brand_enums
import app.db.enums as db_enums


class DBPartnerBrand(pydantic.BaseModel):
    id: int
    name: str
    tagline: str | None
    is_active: bool

    # External Identifiers
    store_type: db_enums.StoreType
    store_identifier: int


class BrandValidationError(api_schemas.SwaggerBase):
    name: brand_enums.BrandValidationErrorType
    message: str
    detail: dict[str, typing.Any]


class BasePartnerBrandDTO(api_schemas.SwaggerBase):
    name: str
    tagline: str | None
    store_type: db_enums.StoreType = pydantic.Field(..., alias="storeType")
    store_identifier: int = pydantic.Field(..., alias="storeIdentifier")

    logo: pydantic.HttpUrl
    website: pydantic.HttpUrl
    support_email: str = pydantic.Field(..., alias="supportEmail")


class PartnerBrandDTO(BasePartnerBrandDTO):
    id: int


class PartnerBrandRequestDTO(BasePartnerBrandDTO): ...


class GetBrandByIdResponse(pydantic.BaseModel):
    ok: typing.Literal[True] = True
    result: PartnerBrandDTO
