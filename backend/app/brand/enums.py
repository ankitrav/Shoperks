import app.enums as app_enums


class BrandValidationErrorType(app_enums.BaseEnum):
    INVALID_NAME = "invalid_name"
    INVALID_TAGLINE = "invalid_tagline"

    DUPLICATE_NAME = "duplicate_name"
    DUPLICATE_EXTERNAL_ID = "duplicate_external_id"
