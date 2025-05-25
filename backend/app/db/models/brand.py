from typing import TYPE_CHECKING

import sqlalchemy.dialects.postgresql as postgresql
from sqlalchemy import BigInteger, Boolean, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

import app.db.base as db_base
import app.db.enums as db_enums
import app.db.mixins as db_mixins

if TYPE_CHECKING:
    from app.db.models import PartnerDeal, PartnerOrder


class PartnerBrand(db_base.Base, db_mixins.TimestampMetadataMixin):
    __tablename__ = "t_partner_brand"
    __table_args__ = (
        # External identifier should be unique
        UniqueConstraint("store_type", "store_identifier"),
        # Name should be unique
        UniqueConstraint("name"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)

    # Unique identifier for the bran
    store_type: Mapped[db_enums.StoreType] = mapped_column(
        postgresql.ENUM(db_enums.StoreType)
    )
    store_identifier: Mapped[int] = mapped_column(BigInteger)

    # Attributes
    name: Mapped[str] = mapped_column(String)
    tagline: Mapped[str | None] = mapped_column(String)

    # Non-nullable since we will set placeholder values
    logo: Mapped[str] = mapped_column(String)
    website: Mapped[str] = mapped_column(String)
    support_email: Mapped[str] = mapped_column(String)

    # Secret Key
    secret_key_hash: Mapped[str] = mapped_column(String)

    # Metadata
    is_active: Mapped[bool] = mapped_column(Boolean)

    # Deals
    deals: Mapped[list["PartnerDeal"]] = relationship(
        "PartnerDeal", back_populates="brand"
    )

    # Saved Orders
    orders: Mapped[list["PartnerOrder"]] = relationship(
        "PartnerOrder", back_populates="brand"
    )
