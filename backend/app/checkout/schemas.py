from datetime import datetime

import pydantic

import app.api.schemas as api_schemas
import app.db.enums as db_enums


class IngestCheckoutCustomerDTO(api_schemas.SwaggerBase):
    first_name: str = pydantic.Field(..., alias="firstName")
    last_name: str = pydantic.Field(..., alias="lastName")
    email: str | None = None
    phone: str | None = None


class IngestCheckoutOrderDTO(api_schemas.SwaggerBase):
    currency: str
    amount: int
    coupon_code: str | None = pydantic.Field(None, alias="couponCode")


class IngestCheckoutDTO(api_schemas.SwaggerBase):
    order_identifier: int = pydantic.Field(..., alias="orderIdentifier")
    store_identifier: int = pydantic.Field(..., alias="shopIdentifier")
    store_type: db_enums.StoreType = pydantic.Field(..., alias="storeType")
    customer: IngestCheckoutCustomerDTO
    order: IngestCheckoutOrderDTO


class IngestCheckoutResponse(api_schemas.SwaggerBase):
    checkout_id: int = pydantic.Field(..., alias="checkoutId")
    public_identifier: str = pydantic.Field(..., alias="publicIdentifier")


class BaseOrderIngestLog(pydantic.BaseModel):
    public_id: str
    store_type: db_enums.StoreType
    order_identifier: int
    store_identifier: int
    received_at: datetime


class DBOrderIngestLogUpsert(BaseOrderIngestLog):
    payload: IngestCheckoutDTO


class DBOrderIngestLog(BaseOrderIngestLog):
    id: int
    status: db_enums.IngestStatus
    error: str | None
    payload: IngestCheckoutDTO | None = None
