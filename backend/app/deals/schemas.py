from datetime import datetime

import pydantic


class DBPartnerDeal(pydantic.BaseModel):
    id: int

    start_time: datetime
    end_time: datetime
    is_active: bool

    code: str
    title: str
    description: str
    image: str
    valid_till: datetime

    allocated_count: int
    max_allocations: int
