from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import LaborViewSet, MaintenancePlanViewSet, QuickBooksSettingsView, WorkOrderViewSet

router = SimpleRouter(trailing_slash=False)
router.register("work-orders", WorkOrderViewSet, basename="work-orders")
router.register("labor", LaborViewSet, basename="labor")
router.register("maintenance-plans", MaintenancePlanViewSet, basename="maintenance-plans")
urlpatterns = [
    path("quickbooks-settings", QuickBooksSettingsView.as_view(), name="quickbooks-settings"),
    *router.urls,
]
