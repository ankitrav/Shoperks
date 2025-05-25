from fastapi import APIRouter

import app.brand.routes as brand_routes
import app.checkout.routes as checkout_routes

api_router = APIRouter()
api_router.include_router(checkout_routes.router)
api_router.include_router(brand_routes.router)
