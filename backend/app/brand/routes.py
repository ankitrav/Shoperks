import fastapi
from loguru import logger

import app.api.schemas as api_schemas
import app.brand.schemas as brand_schemas
import app.brand.service as brand_service
import app.uow as app_uow

router = fastapi.APIRouter(tags=["brand"], prefix="/brand")


@router.get(
    "/{brand_id}",
    response_model=brand_schemas.GetBrandByIdResponse,
    responses={404: {"model": api_schemas.Generic404Response}},
)
async def get_brand_by_id(
    brand_id: int,
    uow: app_uow.UoW = fastapi.Depends(app_uow.UoW),
) -> brand_schemas.GetBrandByIdResponse:
    result = brand_service.get_brand_dto_by_id(uow, brand_id=brand_id)
    return brand_schemas.GetBrandByIdResponse(ok=True, result=result)


@router.post("/")
async def create_brand(
    request: brand_schemas.PartnerBrandRequestDTO,
    uow: app_uow.UoW = fastapi.Depends(app_uow.UoW),
):
    return brand_service.create_brand_dto(uow, brand_dto=request)
