import fastapi
import sqlalchemy.orm as orm
from loguru import logger

from app.core.config import settings
from app.db.session import get_db_session


class UoW:
    def __init__(
        self,
        # Required dependencies
        db_session: orm.Session = fastapi.Depends(get_db_session),
        dry_run: bool = fastapi.Depends(lambda: False),
    ) -> None:
        self._db_session = db_session
        self.settings = settings
        self._dry_run = dry_run

    def get_db_session(self):
        return self._db_session

    def get_config(self):
        return self._settings

    def commit(self):
        if self._dry_run:
            logger.warning("Skipping commit in dry run mode")
            return

        self._db_session.commit()

    @classmethod
    def for_tasks(cls, dry_run: bool = False):
        return cls(db_session=get_db_session, dry_run=dry_run)
