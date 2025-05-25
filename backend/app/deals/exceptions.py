from app.exceptions import AppHTTPException


class BrandException(AppHTTPException):
    pass


class BrandNotFoundError(BrandException):
    def __init__(self, message: str):
        super().__init__(
            status_code=404,
            detail=message,
        )
