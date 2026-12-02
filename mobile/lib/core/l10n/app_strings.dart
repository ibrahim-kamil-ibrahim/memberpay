import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:shared_preferences/shared_preferences.dart';

class LocaleCubit extends Cubit<String> {
  LocaleCubit() : super('en') {
    _load();
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString('app_lang');
    if (saved == 'om' || saved == 'en') emit(saved!);
  }

  Future<void> setLanguage(String lang) async {
    if (lang != 'en' && lang != 'om') return;
    emit(lang);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('app_lang', lang);
  }
}

class AppStrings {
  final String lang;
  const AppStrings._(this.lang);

  static AppStrings of(String lang) => AppStrings._(lang == 'om' ? 'om' : 'en');

  bool get isOm => lang == 'om';

  String get appTitle => 'RISA Membership';
  String get tagline => isOm ? 'Bulchiinsa Miseensotaa fi Kaffaltii Ammayyaa' : 'Smart Member & Payment Management';
  String get home => isOm ? 'Mana' : 'Home';
  String get members => isOm ? 'Miseensota' : 'Members';
  String get payments => isOm ? 'Kaffaltii' : 'Payments';
  String get sms => 'SMS';
  String get settings => isOm ? 'Qindaa’ina' : 'Settings';

  String get welcomeBack => isOm ? 'Baga Nagaan Deebitan' : 'Welcome back';
  String get loginSubtitle => isOm ? 'Herrega bulchaa keessaniin seenaa' : 'Sign in to manage members, payments & SMS';
  String get adminLogin => isOm ? 'Seensa Bulchaa' : 'Admin Login';
  String get username => isOm ? 'Maqaa Fayyadamaa' : 'Username';
  String get password => isOm ? 'Jecha Darbii' : 'Password';
  String get signIn => isOm ? 'Seeni' : 'Sign In';
  String get logout => isOm ? 'Ba’i' : 'Logout';
  String get requiredField => isOm ? 'Dirqama guutamuu qaba' : 'Required';

  String get greetingMorning => isOm ? 'Akkam bultan' : 'Good morning';
  String get greetingAfternoon => isOm ? 'Akkam ooltan' : 'Good afternoon';
  String get greetingEvening => isOm ? 'Akkam galgaltan' : 'Good evening';

  String get dashboard => isOm ? 'Daashboordii' : 'Dashboard';
  String get financialOverview => isOm ? 'Ibsa Faayinaansii' : 'Financial Overview';
  String get quickActions => isOm ? 'Tarkaanfii Ariifataa' : 'Quick Actions';
  String get totalMembers => isOm ? 'Miseensota Waliigalaa' : 'Total Members';
  String get activeMembers => isOm ? 'Hojii Irra' : 'Active';
  String get collected => isOm ? 'Kan Kaffalame' : 'Total Collected';
  String get overdue => isOm ? 'Yeroo Darbe' : 'Overdue';
  String get penalties => isOm ? 'Adabbii' : 'Penalties';
  String get todayPayments => isOm ? 'Har’a' : 'Today';
  String get monthCollection => isOm ? 'Ji’a Kana' : 'This Month';
  String get todaysDue => isOm ? 'Kaffaltii Har’aa' : "Today's Due";
  String get overdueMembers => isOm ? 'Miseensota Yeroon Darbe' : 'Overdue Members';
  String get recentPayments => isOm ? 'Kaffaltiiwwan Dhiyoo' : 'Recent Payments';
  String get viewAll => isOm ? 'Hunda Ilaali' : 'View All';

  String get addMember => isOm ? 'Miseensa Dabali' : 'Add Member';
  String get editMember => isOm ? 'Miseensa Gulaali' : 'Edit Member';
  String get memberDetail => isOm ? 'Ibsa Miseensaa' : 'Member Detail';
  String get searchMembers => isOm ? 'Maqaa, lakkoofsa ykn bilbilaan barbaadi' : 'Search by name, number, or phone';
  String get fullName => isOm ? 'Maqaa Guutuu' : 'Full Name';
  String get phoneNumber => isOm ? 'Lakkoofsa Bilbilaa' : 'Phone Number';
  String get address => isOm ? 'Teessoo' : 'Address';
  String get defaultAmount => isOm ? 'Hanga Kaffaltii Durtii (ETB)' : 'Default Amount (ETB)';
  String get save => isOm ? 'Olkaa’i' : 'Save';
  String get cancel => isOm ? 'Haqi' : 'Cancel';

  String get recordPayment => isOm ? 'Kaffaltii Galmeessi' : 'Record Payment';
  String get schedules => isOm ? 'Sagantaa Kaffaltii' : 'Payment Schedules';
  String get paymentCalendar => isOm ? 'Kaaleendarii Kaffaltii' : 'Payment Calendar';
  String get paymentHistory => isOm ? 'Seenaa Kaffaltii' : 'Payment History';
  String get penaltyManagement => isOm ? 'Bulchiinsa Adabbii' : 'Penalty Management';
  String get smsCenter => isOm ? 'Wiirtuu SMS' : 'SMS Center';
  String get smsTemplates => isOm ? 'Unkaalee SMS' : 'SMS Templates';
  String get reports => isOm ? 'Gabaasa Faayinaansii' : 'Financial Reports';
  String get adminProfile => isOm ? 'Profaayila Bulchaa' : 'Admin Profile';

  String get sendSms => isOm ? 'SMS Ergi' : 'Send SMS';
  String get language => isOm ? 'Afaan' : 'Language';
  String get retry => isOm ? 'Irra Deebi’i' : 'Retry';
  String get noData => isOm ? 'Ragaan hin jiru' : 'No data available';
  String get noMembersFound => isOm ? 'Miseensonni hin argamne. Miseensa jalqabaa dabali.' : 'No members found. Add your first member to get started.';
  String get noPaymentsFound => isOm ? 'Kaffaltiin galmaa’e hin jiru.' : 'No payments recorded yet.';
  String get noSchedulesFound => isOm ? 'Sagantaan kaffaltii hin jiru.' : 'No payment schedules available.';
  String get noReportsFound => isOm ? 'Yeroo kanaaf ragaan faayinaansii hin jiru.' : 'No financial data available for this period.';

  String get notSet => isOm ? 'Hin murtoofne' : 'Not set';
  String get preferredLanguage => isOm ? 'Afaan SMS' : 'SMS Language';
  String get addPayment => isOm ? 'Kaffaltii Dabali' : 'Add Payment';
  String get intervalMonths => isOm ? 'Yeroo (Ji’ootaan)' : 'Interval (Months)';
  String everyNMonths(int months) {
    if (months == 1) return isOm ? 'Ji’a hunda (1)' : 'Every 1 month';
    return isOm ? 'Ji’a $months hunda' : 'Every $months months';
  }
  String hasPaidQuestion(String name, String amount) =>
      isOm ? '$name $amount kaffaleeraa?' : 'Has $name paid $amount?';
  String get done => isOm ? 'Kaffaleera' : 'Done';
  String get notPaid => isOm ? 'Hin Kaffalamne' : 'Not Paid';
  String get grantExtension => isOm ? 'Yeroo Dheeressi' : 'Grant Extension';
  String get waivePenalty => isOm ? 'Adabbii Haqi' : 'Waive Penalty';
  String get sendSmsNow => isOm ? 'Amma SMS Ergi' : 'Send SMS Now';
  String get daysOverdue => isOm ? 'guyyaa darbe' : 'days overdue';
  String get principal => isOm ? 'Bu’uura' : 'Principal';
  String get total => isOm ? 'Waliigala' : 'Total';
  String get deleteMember => isOm ? 'Miseensa Haqi' : 'Delete Member';
  String get deleteMemberConfirm => isOm
      ? 'Miseensa kanaa fi ragaalee isaa (kaffaltii, sagantaa, adabbii, SMS) hunda dhaabbataan haquu barbaaddaa?'
      : 'Permanently delete this member and all their payments, schedules, penalties, and SMS logs?';
  String get editSchedule => isOm ? 'Sagantaa Gulaali' : 'Edit Schedule';
  String get nextDueDate => isOm ? 'Guyyaa Kaffaltii Itti Aanu (YYYY-MM-DD)' : 'Next Due Date (YYYY-MM-DD)';
  String get gracePeriodDays => isOm ? 'Yeroo Eegumsaa (guyyoota)' : 'Grace Period (days)';
}
