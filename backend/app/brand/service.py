import app.brand.enums as brand_enums
import app.brand.exceptions as brand_exceptions
import app.brand.repo as brand_repo
import app.brand.schemas as brand_schemas
import app.uow as app_uow


def get_brand_dto_by_id(
    uow: app_uow.UoW, *, brand_id: int
) -> brand_schemas.PartnerBrandDTO:
    matched_brand = brand_repo.get_one_by_id(
        db_session=uow.get_db_session(),
        brand_id=brand_id,
        raise_on_none=True,
        response_model=brand_schemas.PartnerBrandDTO,
    )

    return matched_brand


def _validate_brand_dto(
    uow: app_uow.UoW, *, brand_dto: brand_schemas.PartnerBrandDTO
) -> None:
    errors: list[brand_schemas.BrandValidationError] = []

    if brand_dto.name.strip() == "":
        errors.append(
            brand_schemas.BrandValidationError(
                name=brand_enums.BrandValidationErrorType.INVALID_NAME,
                message="Name cannot be empty",
                detail={
                    "name": brand_dto.name,
                },
            )
        )

    stripped_tagline = brand_dto.tagline.strip()
    if stripped_tagline == "":
        brand_dto.tagline = None

    # Name should be unique
    is_name_unique = brand_repo.is_brand_name_unique(
        db_session=uow.get_db_session(),
        name=brand_dto.name,
    )
    if not is_name_unique:
        errors.append(
            brand_schemas.BrandValidationError(
                name=brand_enums.BrandValidationErrorType.INVALID_NAME,
                message="Name is already taken",
                detail={
                    "name": brand_dto.name,
                },
            )
        )

    # Store type and store identifier should be unique
    matching_external_brand = brand_repo.get_one_by_store_identifier_and_store_type(
        db_session=uow.get_db_session(),
        store_identifier=brand_dto.store_identifier,
        store_type=brand_dto.store_type,
        raise_on_none=False,
    )
    if matching_external_brand is not None:
        errors.append(
            brand_schemas.BrandValidationError(
                name=brand_enums.BrandValidationErrorType.DUPLICATE_EXTERNAL_ID,
                message="External identifier is already taken",
                detail={
                    "store_type": brand_dto.store_type,
                    "store_identifier": brand_dto.store_identifier,
                },
            )
        )

    return errors


def create_brand_dto(uow: app_uow.UoW, *, brand_dto: brand_schemas.PartnerBrandDTO):
    validation_errors = _validate_brand_dto(uow, brand_dto=brand_dto)
    if validation_errors:
        raise brand_exceptions.BrandValidationError(
            brand_name=brand_dto.name, errors=validation_errors
        )

    return "True"
