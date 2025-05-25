from datetime import datetime
from typing import TYPE_CHECKING, Optional

import sqlalchemy.dialects.postgresql as postgresql
from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

import app.db.base as db_base
import app.db.enums as db_enums
import app.db.mixins as db_mixins

if TYPE_CHECKING:
    from app.db.models import PartnerBrand, PartnerDeal


class OrderIngestLog(db_base.Base):
    __tablename__ = "t_order_ingest_log"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # Base64-encoded CSV of (store_type, order_identifier, store_identifier)
    # Shared with the application for tracking purposes
    public_id: Mapped[str] = mapped_column(String, unique=True)

    store_type: Mapped[db_enums.StoreType] = mapped_column(
        postgresql.ENUM(db_enums.StoreType)
    )
    order_identifier: Mapped[int] = mapped_column(BigInteger)
    store_identifier: Mapped[int] = mapped_column(BigInteger)

    payload: Mapped[dict] = mapped_column(postgresql.JSONB)

    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    status: Mapped[db_enums.IngestStatus] = mapped_column(
        Enum(db_enums.IngestStatus), default=db_enums.IngestStatus.PENDING
    )
    error: Mapped[str | None] = mapped_column(Text)


class PartnerOrderCustomer:
    first_name: Mapped[str] = mapped_column(String)
    last_name: Mapped[str] = mapped_column(String)
    email: Mapped[str | None] = mapped_column(String)
    phone: Mapped[str | None] = mapped_column(String)
    gender: Mapped[db_enums.CustomerGender] = mapped_column(
        Enum(db_enums.CustomerGender)
    )


class PartnerOrder(
    db_base.Base, PartnerOrderCustomer, db_mixins.TimestampMetadataMixin
):
    __tablename__ = "t_partner_order"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # Public Identifier
    public_id: Mapped[str] = mapped_column(String, unique=True)

    # Unique identifier for the order
    order_identifier: Mapped[int] = mapped_column(BigInteger)
    brand_id: Mapped[int] = mapped_column(ForeignKey("t_partner_brand.id"))
    brand: Mapped["PartnerBrand"] = relationship(
        "PartnerBrand", back_populates="orders"
    )

    # Order Time, don't set default since it is based on ingestion time
    order_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    # Order Metadata
    amount: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(String)
    coupon_code: Mapped[str | None] = mapped_column(String)

    # Redemption Metadata
    is_clicked: Mapped[bool] = mapped_column(Boolean, default=False)
    is_redeemed: Mapped[bool] = mapped_column(Boolean, default=False)

    redeemed_deal_id: Mapped[int | None] = mapped_column(
        ForeignKey("t_partner_deal.id")
    )
    redeemed_deal: Mapped[Optional["PartnerDeal"]] = relationship("PartnerDeal")
