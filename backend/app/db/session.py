import sqlalchemy.orm as orm
from sqlalchemy import create_engine

from app.core.config import settings

engine = create_engine(str(settings.SQLALCHEMY_DATABASE_URI))


def get_db_session():
    try:
        session = orm.Session(engine)
        yield session
    finally:
        session.rollback()
        session.close()
