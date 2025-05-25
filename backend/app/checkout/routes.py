import fastapi
from loguru import logger

import app.checkout.schemas as checkout_schemas
import app.checkout.service as checkout_service
import app.uow as app_uow

router = fastapi.APIRouter(tags=["checkout"], prefix="/checkout")


# TODO: Add some authorization and secret key validation to allow only shops to add orders for their shops
@router.post(
    "/ingest", response_model=checkout_schemas.IngestCheckoutResponse, status_code=201
)
async def ingest_checkout(
    request: checkout_schemas.IngestCheckoutDTO,
    uow: app_uow.UoW = fastapi.Depends(app_uow.UoW),
):
    try:
        saved_checkout = checkout_service.save_to_log(uow, request)
        return saved_checkout
    except Exception:
        logger.exception("Error ingesting checkout")
        raise fastapi.HTTPException(status_code=500, detail="Error ingesting checkout")
