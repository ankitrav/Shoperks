from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

import app.db.base as db_base
import app.db.mixins as db_mixins

if TYPE_CHECKING:
    from app.db.models import PartnerBrand


class PartnerDeal(db_base.Base, db_mixins.TimestampMetadataMixin):
    __tablename__ = "t_partner_deal"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # Metadata
    is_active: Mapped[bool] = mapped_column(Boolean)
    start_time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    end_time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    code: Mapped[str] = mapped_column(String)
    title: Mapped[str] = mapped_column(String)
    description: Mapped[str] = mapped_column(String)
    image: Mapped[str] = mapped_column(String)
    valid_till: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    allocated_count: Mapped[int] = mapped_column(BigInteger, default=0)
    max_allocations: Mapped[int] = mapped_column(BigInteger)

    # Brand
    brand_id: Mapped[int] = mapped_column(ForeignKey("t_partner_brand.id"))
    brand: Mapped["PartnerBrand"] = relationship("PartnerBrand", back_populates="deals")

    # brand_id and code are unique together
    __table_args__ = (UniqueConstraint("brand_id", "code"),)
