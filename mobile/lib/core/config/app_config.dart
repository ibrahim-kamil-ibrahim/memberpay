class AppConfig {
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:4000/api/v1',
  );

  static const String appName = 'MembaPay';
  static const String currencySymbol = 'Birr';
  static const String defaultTimezone = 'Africa/Addis_Ababa';
}

