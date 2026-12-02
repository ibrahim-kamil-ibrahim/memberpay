class AppConfig {
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'https://membapay-api.onrender.com/api/v1',
  );

  static const String appName = 'RISA Membership';
  static const String currencySymbol = 'Birr';
  static const String defaultTimezone = 'Africa/Addis_Ababa';
}

