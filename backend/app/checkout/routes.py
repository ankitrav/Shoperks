import hashlib

import fastapi
from loguru import logger

import app.brand.repo as brand_repo
import app.checkout.schemas as checkout_schemas
import app.checkout.service as checkout_service
import app.uow as app_uow

router = fastapi.APIRouter(tags=["checkout"], prefix="/checkout")


def _verify_brand_secret(
    uow: app_uow.UoW,
    request: checkout_schemas.IngestCheckoutDTO,
    secret: str | None,
) -> None:
    """Per-brand shared-secret auth: X-Shoperks-Secret must hash to the brand's stored hash."""
    if not secret:
        raise fastapi.HTTPException(status_code=401, detail="Missing X-Shoperks-Secret")

    brand = brand_repo.get_one_by_store_identifier_and_store_type(
        uow.get_db_session(),
        store_identifier=request.store_identifier,
        store_type=request.store_type,
        raise_on_none=False,
    )
    if brand is None:
        raise fastapi.HTTPException(status_code=401, detail="Unknown store")

    secret_hash = hashlib.sha256(secret.encode()).hexdigest()
    stored_hash = getattr(brand, "secret_key_hash", None)
    if stored_hash and secret_hash != stored_hash:
        raise fastapi.HTTPException(status_code=401, detail="Invalid secret")


@router.post(
    "/ingest", response_model=checkout_schemas.IngestCheckoutResponse, status_code=201
)
async def ingest_checkout(
    request: checkout_schemas.IngestCheckoutDTO,
    x_shoperks_secret: str | None = fastapi.Header(None, alias="X-Shoperks-Secret"),
    uow: app_uow.UoW = fastapi.Depends(app_uow.UoW),
):
    _verify_brand_secret(uow, request, x_shoperks_secret)
    try:
        saved_checkout = checkout_service.save_to_log(uow, request)
        return saved_checkout
    except Exception:
        logger.exception("Error ingesting checkout")
        raise fastapi.HTTPException(status_code=500, detail="Error ingesting checkout")
