import typing

from sqlalchemy.orm import Session

import app.db.models as db_models
import app.deals.schemas as deals_schemas


@typing.overload
def get_one_by_code(
    db_session: Session,
    code: str,
    brand_id: int,
    raise_on_none: typing.Literal[True] = True,
) -> deals_schemas.DBPartnerDeal: ...


@typing.overload
def get_one_by_code(
    db_session: Session,
    code: str,
    brand_id: int,
    raise_on_none: typing.Literal[False] = False,
) -> deals_schemas.DBPartnerDeal | None: ...


def get_one_by_code(
    db_session: Session,
    *,
    code: str,
    brand_id: int,
    raise_on_none: bool = True,
) -> deals_schemas.DBPartnerDeal | None:
    query = db_session.query(db_models.PartnerDeal).filter(
        db_models.PartnerDeal.brand_id == brand_id,
        db_models.PartnerDeal.code == code,
    )
    db_deal = query.first()
    if db_deal is None:
        if raise_on_none:
            raise ValueError(
                f"Deal not found for code: {code} and brand_id: {brand_id}"
            )

        return None

    return deals_schemas.DBPartnerDeal(
        id=db_deal.id,
        start_time=db_deal.start_time,
        end_time=db_deal.end_time,
        is_active=db_deal.is_active,
        code=db_deal.code,
        title=db_deal.title,
        description=db_deal.description,
        image=db_deal.image,
        valid_till=db_deal.valid_till,
        allocated_count=db_deal.allocated_count,
        max_allocations=db_deal.max_allocations,
    )
