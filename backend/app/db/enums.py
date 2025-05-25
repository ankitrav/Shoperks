import enum


class BaseEnum(enum.Enum): ...


class StoreType(str, BaseEnum):
    SHOPIFY = "shopify"
    WOO_COMMERCE = "woo_commerce"
    WORDPRESS = "wordpress"


class IngestStatus(str, BaseEnum):
    PENDING = "pending"
    PROCESSED = "processed"
    FAILED = "failed"


class CustomerGender(str, BaseEnum):
    MALE = "male"
    FEMALE = "female"
    OTHER = "other"
