/** Business vertical types — extensible for Grocery, Fashion, etc. */
export type BusinessType = 'PHARMACY' | 'RETAIL' | 'GROCERY' | 'FASHION';

/** All monetary values are stored as integer paise (1 INR = 100 paise). */
export type Paise = number;

export type PaymentMethod = 'CASH' | 'CARD' | 'UPI';

export type MovementType =
  | 'OPENING_STOCK'
  | 'PURCHASE'
  | 'SALE'
  | 'SALE_RETURN'
  | 'PURCHASE_RETURN'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'DAMAGE'
  | 'EXPIRED'
  | 'TRANSFER_IN'
  | 'TRANSFER_OUT';

export type IdempotencyStatus = 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type SaleStatus = 'COMPLETED' | 'CANCELLED' | 'VOID';

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INSUFFICIENT_STOCK'
  | 'PRODUCT_EXPIRED'
  | 'DUPLICATE_TRANSACTION'
  | 'DATABASE_ERROR'
  | 'INTERNAL_ERROR'
  | 'TENANT_DISABLED'
  | 'NO_LICENSE'
  | 'LICENSE_REVOKED'
  | 'LICENSE_EXPIRED'
  | 'LICENSE_INVALID'
  | 'ALREADY_LOGGED_IN'
  | 'NO_ACTIVE_TERMINAL'
  | 'TERMINAL_NOT_REGISTERED'
  | 'TERMINAL_LIMIT_REACHED'
  | 'TERMINAL_ENTITLEMENT_BELOW_USAGE'
  | 'USER_SEAT_LIMIT_REACHED'
  | 'USER_SEAT_ENTITLEMENT_BELOW_USAGE'
  | 'INVALID_PAIRING_CODE'
  | 'AMBIGUOUS_USER_SHOP'
  | 'SYSTEM_TENANT_PROTECTED'
  | 'TRIAL_NOT_RENEWABLE'
  // Subscription renewal requests (UPI payment approved by the vendor admin).
  | 'RENEWAL_REQUEST_PENDING'
  | 'RENEWAL_REQUEST_NOT_PENDING'
  | 'PAYMENT_REFERENCE_IN_USE'
  // Pharmacy signup verification (email + WhatsApp one-time codes).
  | 'INVALID_CODE'
  | 'VERIFICATION_REQUIRED'
  | 'TOO_MANY_ATTEMPTS'
  // Vendor-admin platform notification settings.
  | 'INVALID_NOTIFICATION_SETTING'
  // Integration configuration (app_settings) and notification delivery.
  | 'ENCRYPTION_NOT_CONFIGURED'
  | 'UNKNOWN_SETTING_GROUP'
  | 'UNKNOWN_SETTING'
  | 'INCOMPLETE_CONFIG';

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  error: ApiErrorBody;
  requestId: string;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  requestId: string;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;

export interface HealthStatus {
  status: 'healthy' | 'unhealthy';
  database: {
    readable: boolean;
    writable: boolean;
  };
  timestamp: string;
}
