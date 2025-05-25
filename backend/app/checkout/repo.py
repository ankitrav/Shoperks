import sqlalchemy
from sqlalchemy.orm import Session, defer

import app.checkout.schemas as checkout_schemas
import app.db.enums as db_enums
import app.db.models as db_models


def create_one(
    db_session: Session,
    *,
    order_request: checkout_schemas.DBOrderIngestLogUpsert,
) -> checkout_schemas.DBOrderIngestLog:
    payload = order_request.payload.model_dump(mode="json")

    inserted_order_id = db_session.execute(
        sqlalchemy.insert(db_models.OrderIngestLog)
        .values(
            public_id=order_request.public_id,
            store_type=order_request.store_type,
            order_identifier=order_request.order_identifier,
            store_identifier=order_request.store_identifier,
            received_at=order_request.received_at,
            payload=payload,
            status=db_enums.IngestStatus.PENDING,
            error=None,
        )
        .returning(db_models.OrderIngestLog.id)
    ).scalar_one()

    return checkout_schemas.DBOrderIngestLog(
        id=inserted_order_id,
        public_id=order_request.public_id,
        store_type=order_request.store_type,
        order_identifier=order_request.order_identifier,
        store_identifier=order_request.store_identifier,
        received_at=order_request.received_at,
        status=db_enums.IngestStatus.PENDING,
        error=None,
    )


def _deserialize_ingest_checkout_dto(
    model_dump: dict,
) -> checkout_schemas.IngestCheckoutDTO:
    # Don't validate since deserialization and serialization are managed by the pydantic model
    return checkout_schemas.DBOrderIngestLog.model_construct(**model_dump)


def get_pending_orders(
    db_session: Session,
    *,
    limit: int = 10,
    load_payload: bool = True,
) -> list[checkout_schemas.DBOrderIngestLog]:
    options = []
    if not load_payload:
        options.append(defer("payload"))

    query = (
        db_session.query(db_models.OrderIngestLog)
        .filter(db_models.OrderIngestLog.status == db_enums.IngestStatus.PENDING)
        .options(*options)
        .order_by(db_models.OrderIngestLog.received_at.asc())
        .limit(limit)
    )

    results = query.all()
    return [
        checkout_schemas.DBOrderIngestLog(
            id=result.id,
            public_id=result.public_id,
            store_type=result.store_type,
            order_identifier=result.order_identifier,
            store_identifier=result.store_identifier,
            received_at=result.received_at,
            status=result.status,
            error=result.error,
            payload=(
                _deserialize_ingest_checkout_dto(result.payload)
                if load_payload
                else None
            ),
        )
        for result in results
    ]
