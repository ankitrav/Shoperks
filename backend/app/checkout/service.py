import app.brand.repo as brand_repo
import app.checkout.exceptions as checkout_exceptions
import app.checkout.schemas as checkout_schemas
import app.checkout.utils as checkout_utils
import app.db.models as db_models
import app.order.repo as order_repo
import app.order.schemas as order_schemas
import app.uow as app_uow


def save_to_log(uow: app_uow.UoW, order: checkout_schemas.IngestCheckoutDTO):
    session = uow.get_db_session()

    # Create the sqlalchemy model
    public_identifier = checkout_utils.generate_public_identifier(
        order.store_type, order.order_identifier, order.store_identifier
    )
    order_payload = order.model_dump()
    order_ingest_log = db_models.OrderIngestLog(
        public_id=public_identifier,
        store_type=order.store_type,
        order_identifier=order.order_identifier,
        store_identifier=order.store_identifier,
        payload=order_payload,
    )

    session.add(order_ingest_log)
    session.commit()
    session.refresh(order_ingest_log)

    return checkout_schemas.IngestCheckoutResponse(
        checkoutId=order_ingest_log.id,
        publicIdentifier=order_ingest_log.public_id,
    )


def _transform_and_validate_customer(
    checkout: checkout_schemas.IngestCheckoutCustomerDTO,
):
    checkout.first_name = checkout.first_name.strip()
    checkout.last_name = checkout.last_name.strip()

    if checkout.first_name.strip() == "":
        raise checkout_exceptions.IngestCheckoutValidationError(
            "first_name", "First name is required"
        )

    # If email or phone is empty strings, set to None
    if checkout.email is not None and checkout.email.strip() == "":
        checkout.email = None

    if checkout.phone is not None and checkout.phone.strip() == "":
        checkout.phone = None

    # Both email and phone can't be None
    if checkout.email is None and checkout.phone is None:
        raise checkout_exceptions.IngestCheckoutValidationError(
            "missing_contact", "Email or phone is required for customer"
        )

    # TODO: Consider adding a validation on email or phone
    # Most likely, we don't need to do this since we will be forwarded those from verified sources like Shopify


def _transform_and_validate_order_metadata(
    checkout: checkout_schemas.IngestCheckoutOrderDTO,
):
    # TODO: Add more allowed values for currency
    if checkout.currency not in ["INR", "USD"]:
        raise checkout_exceptions.IngestCheckoutValidationError(
            "currency", "Currency must be either INR or USD"
        )

    if checkout.amount <= 0:
        raise checkout_exceptions.IngestCheckoutValidationError(
            "amount", "Amount must be greater than 0"
        )

    # If coupon code is empty string, set to None
    if checkout.coupon_code is not None and checkout.coupon_code.strip() == "":
        checkout.coupon_code = None


def process_pending_order_ingestion(
    uow: app_uow.UoW,
    order_ingest_log: checkout_schemas.DBOrderIngestLog,
) -> order_schemas.DBPartnerOrder:
    checkout_dto_payload = order_ingest_log.payload

    _transform_and_validate_customer(checkout_dto_payload.customer)
    _transform_and_validate_order_metadata(checkout_dto_payload.order)

    # Ensure store_identifier and store_type is a valid brand
    matching_brand = brand_repo.get_one_by_store_identifier_and_store_type(
        uow.get_db_session(),
        store_identifier=checkout_dto_payload.store_identifier,
        store_type=checkout_dto_payload.store_type,
        raise_on_none=False,
    )
    if matching_brand is None:
        raise checkout_exceptions.IngestCheckoutValidationError(
            "brand_id",
            f"Brand not found for store_identifier: {checkout_dto_payload.store_identifier} and store_type: {checkout_dto_payload.store_type}",
        )

    order_time = order_ingest_log.received_at
    created_order = order_repo.create_one(
        uow.get_db_session(),
        order_request=order_schemas.DBPartnerOrderUpsert(
            public_id=order_ingest_log.public_id,
            order_identifier=checkout_dto_payload.order_identifier,
            brand_id=matching_brand.id,
            order_time=order_time,
            amount=checkout_dto_payload.order.amount,
            currency=checkout_dto_payload.order.currency,
            coupon_code=checkout_dto_payload.order.coupon_code,
        ),
    )
    return created_order
