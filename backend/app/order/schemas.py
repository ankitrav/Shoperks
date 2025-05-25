from datetime import datetime

import pydantic


class BasePartnerOrder(pydantic.BaseModel):
    public_id: str
    order_identifier: int
    brand_id: int
    order_time: datetime
    amount: int
    currency: str
    coupon_code: str | None


class DBPartnerOrderUpsert(BasePartnerOrder): ...


class DBPartnerOrder(BasePartnerOrder):
    id: int

    # Redemption Metadata
    is_clicked: bool
    is_redeemed: bool
    redemption_coupon_id: int | None
