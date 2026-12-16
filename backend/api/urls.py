from django.urls import path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView
from rest_framework.permissions import IsAdminUser

from api import views

urlpatterns = [
    path("health/", views.HealthView.as_view(), name="health"),
    # Public catalog
    path("categories/", views.CategoryListView.as_view(), name="category-list"),
    path("brands/", views.BrandListView.as_view(), name="brand-list"),
    path("products/", views.ProductListView.as_view(), name="product-list"),
    path("products/<slug:slug>/", views.ProductDetailView.as_view(),
         name="product-detail"),
    # Public order creation (POST only)
    path("orders/", views.PublicOrderCreateView.as_view(), name="order-create"),
    # Session auth
    path("auth/csrf/", views.CsrfView.as_view(), name="auth-csrf"),
    path("auth/login/", views.LoginView.as_view(), name="auth-login"),
    path("auth/logout/", views.LogoutView.as_view(), name="auth-logout"),
    path("auth/me/", views.MeView.as_view(), name="auth-me"),
    # Staff admin
    path("admin/orders/", views.AdminOrderListView.as_view(),
         name="admin-order-list"),
    path("admin/orders/<int:pk>/", views.AdminOrderDetailView.as_view(),
         name="admin-order-detail"),
    path("admin/inventory/", views.AdminInventoryListView.as_view(),
         name="admin-inventory-list"),
    path("admin/inventory/adjustments/",
         views.AdminAdjustmentListCreateView.as_view(),
         name="admin-inventory-adjustments"),
    path("admin/purchases/", views.AdminPurchaseListCreateView.as_view(),
         name="admin-purchase-list-create"),
    path("admin/purchases/<int:pk>/", views.AdminPurchaseDetailView.as_view(),
         name="admin-purchase-detail"),
    path("admin/transfers/", views.AdminTransferListCreateView.as_view(),
         name="admin-transfer-list-create"),
    path("admin/transfers/<int:pk>/", views.AdminTransferDetailView.as_view(),
         name="admin-transfer-detail"),
    path("admin/customers/", views.AdminCustomerListView.as_view(),
         name="admin-customer-list"),
    path("admin/customers/<int:pk>/redeem-points/",
         views.AdminCustomerRedeemPointsView.as_view(),
         name="admin-customer-redeem-points"),
    path("admin/money-bag/transactions/",
         views.AdminMoneyBagListCreateView.as_view(),
         name="admin-money-bag-transactions"),
    path("admin/reports/sales/", views.AdminSalesReportView.as_view(),
         name="admin-sales-report"),
    path("admin/reports/quantity-by-month/",
         views.AdminQuantityByMonthReportView.as_view(),
         name="admin-quantity-by-month-report"),
    path("admin/reports/revenue-by-year/",
         views.AdminRevenueByYearReportView.as_view(),
         name="admin-revenue-by-year-report"),
    path("admin/reports/inventory-value/",
         views.AdminInventoryValueReportView.as_view(),
         name="admin-inventory-value-report"),
    path("admin/reports/staff-money/",
         views.AdminStaffMoneyReportView.as_view(),
         name="admin-staff-money-report"),
    path("admin/reports/money-bag/",
         views.AdminMoneyBagReportView.as_view(),
         name="admin-money-bag-report"),
    # OpenAPI schema/docs (staff only)
    path("schema/", SpectacularAPIView.as_view(permission_classes=[IsAdminUser]),
         name="schema"),
    path("docs/", SpectacularSwaggerView.as_view(
        url_name="schema", permission_classes=[IsAdminUser]), name="docs"),
]
