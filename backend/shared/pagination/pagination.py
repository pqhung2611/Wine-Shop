import math

from rest_framework.pagination import PageNumberPagination

from shared.responses.responses import ApiResponse


class StandardPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100

    def get_paginated_response(self, data):
        page_size = self.get_page_size(self.request) or self.page_size
        count = self.page.paginator.count
        pagination = {
            "page": self.page.number,
            "page_size": page_size,
            "total_records": count,
            "total_pages": math.ceil(count / page_size) if count else 0,
            "has_next": self.page.has_next(),
            "has_previous": self.page.has_previous(),
        }
        return ApiResponse.success(data=data, pagination=pagination)
