import asyncio
import logging
import time

import app.checkout.exceptions as checkout_exceptions
import app.checkout.repo as checkout_repo
import app.checkout.service as checkout_service
import app.db.enums as db_enums
import app.uow as app_uow

logger = logging.getLogger(__name__)


async def poll_pending_logs(interval: int = 5):
    uow = app_uow.UoW.for_tasks()

    iter_failed_count = 0
    while True:
        iter_start_time = time.time()
        try:
            pending_logs = checkout_repo.get_pending_orders(
                db_session=uow.get_db_session(),
                limit=10,
                load_payload=True,
            )

            for pending_log in pending_logs:
                try:
                    logger.info(f"Processing ingested checkout: {pending_log.id}")

                    # Try to create the order
                    created_order = checkout_service.process_pending_order_ingestion(
                        uow=uow,
                        order_ingest_log=pending_log,
                    )

                    pending_log.status = db_enums.IngestStatus.PROCESSED
                    logger.debug(
                        "Ingested pending order: {ingestion_id} as order: {order_id}",
                        ingestion_id=pending_log.id,
                        order_id=created_order.id,
                    )
                    uow.commit()
                except checkout_exceptions.IngestCheckoutValidationError as e:
                    pending_log.status = db_enums.IngestStatus.FAILED
                    pending_log.error = "Validation Error: " + str(e)
                    uow.commit()

                except Exception as e:
                    logger.exception(
                        "Unknown error processing ingested checkout: {ingestion_id}",
                        ingestion_id=pending_log.id,
                    )
                    pending_log.status = db_enums.IngestStatus.FAILED
                    pending_log.error = "Unknown Error: " + str(e)
                    uow.commit()

        except Exception as e:
            logger.exception("Polling loop error")
            if iter_failed_count >= 3:
                logger.error("Too many errors, exiting")
                raise e

            iter_failed_count += 1

        elapsed_time = time.time() - iter_start_time
        if elapsed_time < interval:
            logger.info(f"Sleeping for {interval - elapsed_time} seconds")
            await asyncio.sleep(interval - elapsed_time)
        else:
            continue
