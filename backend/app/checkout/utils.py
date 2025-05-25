import base64

import app.db.enums as db_enums


def base64_urlsafe_encode(input_string: str) -> str:
    """Encodes a string into its Base64 URL-safe representation."""
    return base64.urlsafe_b64encode(input_string.encode("utf-8")).decode("utf-8")


def base64_urlsafe_decode(encoded_string: str) -> str:
    """Decodes a Base64 URL-safe encoded string back to its original representation."""
    return base64.urlsafe_b64decode(encoded_string.encode("utf-8")).decode("utf-8")


def generate_public_identifier(
    store_type: db_enums.StoreType, order_identifier: int, store_identifier: int
) -> str:
    return base64_urlsafe_encode(
        f"{store_type.value}:{order_identifier}:{store_identifier}"
    )


def parse_public_identifier(
    public_identifier: str,
) -> tuple[db_enums.StoreType, int, int]:
    store_type, order_identifier, store_identifier = base64_urlsafe_decode(
        public_identifier
    ).split(":")
    return (
        db_enums.StoreType(store_type),
        int(order_identifier),
        int(store_identifier),
    )
