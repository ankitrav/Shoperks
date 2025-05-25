import typing

import sqlalchemy
from sqlalchemy.orm import Session

import app.brand.exceptions as brand_exceptions
import app.brand.schemas as brand_schemas
import app.db.enums as db_enums
import app.db.models as db_models


@typing.overload
def get_one_by_store_identifier_and_store_type(
    db_session: Session,
    store_identifier: int,
    store_type: db_enums.StoreType,
    raise_on_none: typing.Literal[True] = True,
) -> brand_schemas.DBPartnerBrand: ...


@typing.overload
def get_one_by_store_identifier_and_store_type(
    db_session: Session,
    store_identifier: int,
    store_type: db_enums.StoreType,
    raise_on_none: typing.Literal[False] = False,
) -> brand_schemas.DBPartnerBrand | None: ...


def get_one_by_store_identifier_and_store_type(
    db_session: Session,
    *,
    store_identifier: int,
    store_type: db_enums.StoreType,
    raise_on_none: bool = True,
) -> brand_schemas.DBPartnerBrand | None:
    query = db_session.query(db_models.PartnerBrand).filter(
        db_models.PartnerBrand.store_identifier == store_identifier,
        db_models.PartnerBrand.store_type == store_type,
    )
    db_brand = query.first()
    if db_brand is None:
        if raise_on_none:
            raise brand_exceptions.BrandNotFoundError(
                store_identifier=store_identifier, store_type=store_type
            )

        return None

    return brand_schemas.DBPartnerBrand(
        id=db_brand.id,
        name=db_brand.name,
        tagline=db_brand.tagline,
        is_active=db_brand.is_active,
        store_type=db_brand.store_type,
        store_identifier=db_brand.store_identifier,
    )


# Generic a new type bound to the return type
PartnerBrandType = typing.TypeVar(
    "PartnerBrandType",
    bound=brand_schemas.DBPartnerBrand | brand_schemas.PartnerBrandDTO,
)


def _transform_to_dto(
    brand_result: db_models.PartnerBrand,
) -> brand_schemas.PartnerBrandDTO:
    return brand_schemas.PartnerBrandDTO(
        id=brand_result.id,
        name=brand_result.name,
        tagline=brand_result.tagline,
        is_active=brand_result.is_active,
        store_type=brand_result.store_type,
        store_identifier=brand_result.store_identifier,
        logo=brand_result.logo,
        website=brand_result.website,
        support_email=brand_result.support_email,
    )


def _transform_to_schema(
    brand_result: db_models.PartnerBrand,
) -> brand_schemas.DBPartnerBrand:
    return brand_schemas.DBPartnerBrand(
        id=brand_result.id,
        name=brand_result.name,
        tagline=brand_result.tagline,
        is_active=brand_result.is_active,
        store_type=brand_result.store_type,
        store_identifier=brand_result.store_identifier,
    )


@typing.overload
def get_one_by_id(
    db_session: Session,
    brand_id: int,
    raise_on_none: typing.Literal[True] = True,
    response_model: PartnerBrandType = brand_schemas.DBPartnerBrand,
) -> PartnerBrandType: ...


@typing.overload
def get_one_by_id(
    db_session: Session,
    brand_id: int,
    raise_on_none: typing.Literal[False] = False,
    response_model: PartnerBrandType = brand_schemas.DBPartnerBrand,
) -> PartnerBrandType | None: ...


def get_one_by_id(
    db_session: Session,
    brand_id: int,
    raise_on_none: bool = True,
    response_model: PartnerBrandType = brand_schemas.DBPartnerBrand,
) -> PartnerBrandType | None:
    query = db_session.query(db_models.PartnerBrand).filter(
        db_models.PartnerBrand.id == brand_id
    )
    db_brand = query.first()
    if db_brand is None:
        if raise_on_none:
            raise brand_exceptions.BrandNotFoundError(brand_id=brand_id)

        return None

    if issubclass(response_model, brand_schemas.DBPartnerBrand):
        return _transform_to_schema(db_brand)
    elif issubclass(response_model, brand_schemas.PartnerBrandDTO):
        return _transform_to_dto(db_brand)
    else:
        raise NotImplementedError(f"response_model: {response_model}")


def is_brand_name_unique(
    db_session: Session,
    *,
    name: str,
) -> bool:
    lower_case_name = name.lower()
    query = db_session.query(db_models.PartnerBrand).filter(
        sqlalchemy.func.lower(db_models.PartnerBrand.name) == lower_case_name
    )
    db_brand = query.first()
    return db_brand is None


def search_brands(
    db_session: Session,
    *,
    name: str | None = None,
    is_active: bool | None = None,
    store_type: db_enums.StoreType | None = None,
    store_identifier: int | None = None,
    limit: int = 100,
    response_model: PartnerBrandType = brand_schemas.DBPartnerBrand,
) -> list[PartnerBrandType]:
    query = db_session.query(db_models.PartnerBrand)

    if name is not None:
        query = query.filter(db_models.PartnerBrand.name == name)

    if is_active is not None:
        query = query.filter(db_models.PartnerBrand.is_active == is_active)

    if store_type is not None:
        query = query.filter(db_models.PartnerBrand.store_type == store_type)

    if store_identifier is not None:
        query = query.filter(
            db_models.PartnerBrand.store_identifier == store_identifier
        )

    db_brands = query.limit(limit).all()
    if issubclass(response_model, brand_schemas.DBPartnerBrand):
        return [_transform_to_schema(db_brand) for db_brand in db_brands]
    elif issubclass(response_model, brand_schemas.PartnerBrandDTO):
        return [_transform_to_dto(db_brand) for db_brand in db_brands]
    else:
        raise NotImplementedError(f"response_model: {response_model}")
