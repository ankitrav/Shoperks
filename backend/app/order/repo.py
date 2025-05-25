import sqlalchemy
from sqlalchemy.orm import Session

import app.db.models as db_models
import app.order.schemas as order_schemas


def create_one(
    db_session: Session,
    *,
    order_request: order_schemas.DBPartnerOrderUpsert,
) -> order_schemas.DBPartnerOrder:

    inserted_order_id = db_session.execute(
        sqlalchemy.insert(db_models.PartnerOrder)
        .values(
            public_id=order_request.public_id,
            order_identifier=order_request.order_identifier,
            brand_id=order_request.brand_id,
            order_time=order_request.order_time,
            amount=order_request.amount,
            currency=order_request.currency,
            coupon_code=order_request.coupon_code,
            is_clicked=False,
            is_redeemed=False,
            redemption_coupon_id=None,
        )
        .returning(db_models.PartnerOrder.id)
    ).scalar_one()

    return order_schemas.DBPartnerOrder(
        id=inserted_order_id,
        public_id=order_request.public_id,
        order_identifier=order_request.order_identifier,
        brand_id=order_request.brand_id,
        order_time=order_request.order_time,
        amount=order_request.amount,
        currency=order_request.currency,
        coupon_code=order_request.coupon_code,
        is_clicked=False,
        is_redeemed=False,
        redemption_coupon_id=None,
    )
