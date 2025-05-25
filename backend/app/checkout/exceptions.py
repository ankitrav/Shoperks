from app.exceptions import AppHTTPException


class CheckoutException(AppHTTPException):
    pass


class IngestCheckoutValidationError(CheckoutException):
    def __init__(self, check_name: str, message: str):
        super().__init__(
            status_code=400,
            detail=f"Validation - {check_name} failed: {message}",
        )
