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
  String sendResultSummary(int queued, int skipped) =>
      isOm ? 'Qaybtii: $queued • Harsaleen: $skipped' : 'Queued: $queued • Skipped: $skipped';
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

  // ---- Phase 10 — penalty rules ----------------------------------------
  String get penaltyRules => isOm ? 'Xaphameewwan Adabbii' : 'Penalty Rules';
  String get newRule => isOm ? 'Xaphamee Haaraa' : 'New Rule';
  String get editRule => isOm ? 'Xaphamee Gulaali' : 'Edit Rule';
  String get ruleName => isOm ? 'Xaphamee Maqaa' : 'Rule Name';
  String get ruleMethod => isOm ? 'Kan Adabbii' : 'Penalty Method';
  String get dailyAmount => isOm ? 'Hanga Guyyaa (ETB)' : 'Daily Amount (ETB)';
  String get stepAmount => isOm ? 'Hanga Tarkaanfii (ETB)' : 'Step Amount (ETB)';
  String get oneTimeAmount => isOm ? 'Hanga Walqabamee (ETB)' : 'One-time Amount (ETB)';
  String get tiers => isOm ? 'Sadarkooda' : 'Tiers';
  String get addTier => isOm ? 'Sadarkoo Dabali' : 'Add Tier';
  String get fromDay => isOm ? 'Guyyaa Itoofaa' : 'From day';
  String get toDay => isOm ? 'Guyyaa Dhiifaa' : 'To day';
  String get openEndedTier => isOm ? 'Irra kaa’ee (31+' : 'Open-ended (31+';
  String get preview => isOm ? 'Ibssi' : 'Preview';
  String get previewResult => isOm ? 'Bu’urii Ibssaa' : 'Preview Result';
  String get activateRule => isOm ? 'Kakaasi' : 'Activate';
  String get deactivateRule => isOm ? 'Dhiisi' : 'Deactivate';
  String get restoreRule => isOm ? 'Dhiheessi' : 'Restore';
  String get archived => isOm ? 'Kan Dabbee' : 'Archived';
  String get enabled => isOm ? 'Kan Hojii' : 'Enabled';
  String get disabled => isOm ? 'Kan Dhadhabee' : 'Disabled';
  String get timesUsed => isOm ? 'Lakkoofsa Amma Itti Fayyadamame' : 'Times used';
  String get assignedSchedules => isOm ? 'Sagantaawwan Adabbii' : 'Assigned schedules';
  String get deleteRule => isOm ? 'Xaphamee Haqi' : 'Delete Rule';
  String get deleteRuleConfirm => isOm
      ? 'Xaphamee kana haquu barbaaddaa? Kan adeemi fayyadamame dha jechuun kan qabamee dha.'
      : 'Delete this rule? Rules already used by penalties or schedules are archived instead.';
  String get activateRuleConfirm => isOm
      ? 'Xaphamee kana kakaasuun sagantaan hundi adabbii isaa fayyadamuudha.'
      : 'Activating makes every schedule without its own rule use this one.';
  String get noRulesFound => isOm ? 'Xaphameen adabbii hin jiru.' : 'No penalty rules yet.';
  String get ruleSaved => isOm ? 'Xaphameen olkaa’ameera' : 'Rule saved';

  // ---- Phase 10 — allocation, credit & reversal -------------------------
  String get allocationMode => isOm ? 'Kuusaa Hantoomii' : 'Allocation Mode';
  String get oldestFirst => isOm ? 'Duraan Ziroomaa' : 'Oldest first';
  String get selectManually => isOm ? 'Maamilaa Filadhu' : 'Select manually';
  String get holdAsCredit => isOm ? 'Kaabaa Keessatti Qabbi' : 'Hold as credit';
  String get selectInstallments => isOm ? 'Mudda Filadhu' : 'Select installments';
  String get paymentType => isOm ? 'Guddii Kaffaltii' : 'Payment type';
  String get reversePayment => isOm ? 'Kaffaltii Dhiisi' : 'Reverse Payment';
  String get reversalReason => isOm ? 'Murtii Dhiifsaa' : 'Reversal reason';
  String get reversed => isOm ? 'Dhiifame' : 'Reversed';
  String get reverseWarning => isOm
      ? 'Dhiifsuun muddaaf kennaman karaatti deebisa; kaabaa hin jiru irratti qabamee qabni qabatti galchisa. Guyyaa darbee kaabaan yeroo kanaa murteessamee jira.'
      : 'Reversing restores the installments it covered and refunds only credit still available. Credit already spent stays spent.';
  String get transactionReference => isOm ? 'Vuunaa Injifannaa' : 'Transaction Reference';
  String get customMethodName => isOm ? 'Maqaa Kaffaltii Mammee' : 'Custom method name';
  String get otherMethodHint => isOm ? 'Maqaa kaffaltii mataa keessanii galchi' : 'Enter your own payment method name';
  String get applyCredit => isOm ? 'Kaabaa Fayyadami' : 'Apply Credit';
  String get creditBalance => isOm ? 'Haasabii Kaabaa' : 'Credit Balance';
  String get creditApplied => isOm ? 'Kaabaa Kaffaltii Irratti Fayyadamame' : 'Credit applied to charges';
  String get noCreditToApply => isOm ? 'Kaabaa hafe hin jiru' : 'No credit available';
  String get openCharges => isOm ? 'Mudda Bannee' : 'Open charges';
  String get appliedToInstallments => isOm ? 'Muddaaf kenname' : 'Applied to installments';
  String get stayedAsCredit => isOm ? 'Kaabaa Keessatti Hafe' : 'Stayed as credit';

  // ---- Phase 10 — statement & duplicates --------------------------------
  String get memberStatement => isOm ? 'Gabaasa Miseensaa' : 'Member Statement';
  String get viewStatement => isOm ? 'Gabaasa Ilaali' : 'View Statement';
  String get openingBalance => isOm ? 'Balloonni Jalqabaa' : 'Opening balance';
  String get closingBalance => isOm ? 'Balloonni Cinaa' : 'Closing balance';
  String get runningBalance => isOm ? 'Haasabii Sochii' : 'Running balance';
  String get statementEntries => isOm ? 'Galiinsa Gabaasaa' : 'Statement entries';
  String get paymentReceived => isOm ? 'Kaffaltii Dhufe' : 'Payment received';
  String get installmentDue => isOm ? 'Mudda Kaffalamu Qaba' : 'Installment due';
  String get creditReceived => isOm ? 'Kaabaa Dhufe' : 'Credit received';
  String get creditRefunded => isOm ? 'Kaabaa Deebifame' : 'Credit refunded';
  String get paymentReversedEntry => isOm ? 'Kaffaltii Dhiifame' : 'Payment reversed';
  String get penaltyCharged => isOm ? 'Adabbii Kan Karaa' : 'Penalty charged';
  String get penaltyWaived => isOm ? 'Adabbii Haqame' : 'Penalty waived';
  String get duplicatePhones => isOm ? 'Bilbiliwwan Walqunnamu' : 'Duplicate phone numbers';
  String get noDuplicates => isOm ? 'Bilbiliin walqunnamu hin jiru' : 'No duplicate phone numbers';
  String get smsHistory => isOm ? 'Seenaa SMS' : 'SMS History';
  String get refresh => isOm ? 'Hirreeffataa' : 'Refresh';
  String get filterAll => isOm ? 'Hunda' : 'All';
  String get saveRule => isOm ? 'Xaphamee Olkaa’i' : 'Save Rule';
  String get previewHint => isOm
      ? 'Guyyaa darbee 7 amma ibsi — adabbii kun kenna qabu ibsi.'
      : 'Preview the next 7 overdue days — what this rule would charge.';
  String get frequency => isOm ? 'Yeroo Adabbii' : 'Frequency';
  String get frequencyDaily => isOm ? 'Guyyaa' : 'Daily';
  String get frequencyWeekly => isOm ? 'Torban' : 'Weekly';
  String get frequencyOnce => isOm ? 'Yeroo Tokko' : 'Once';
  String get notes => isOm ? 'Yaadannoo' : 'Notes';
  String get maxPenalty => isOm ? 'Adabbii Ibsaa (ETB)' : 'Max penalty (ETB)';
  String get methodFixedDaily => isOm ? 'Guyyaa Waliigalaa' : 'Fixed daily';
  String get methodProgressive => isOm ? 'Olchinaan Guyyaa' : 'Progressive daily';
  String get methodCustom => isOm ? 'Sadarkoo Mammee' : 'Custom tiers';
  String get methodOneTime => isOm ? 'Yeroo Tokko' : 'One time';
  String get methodNone => isOm ? 'Adabbii Hin Jiru' : 'No penalty';
  String get defaultRule => isOm ? 'Durtii' : 'Default';
  String get amountETB => isOm ? 'Hanga (ETB)' : 'Amount (ETB)';

  // ---- Phase 10 — record payment extras ---------------------------------
  String get paymentRecorded => isOm ? 'Kaffaltii galmeessameera' : 'Payment recorded';
  String get receiptLabel => isOm ? 'Rakii' : 'Receipt';
  String get creditAdded => isOm ? 'Kaabaa dabalame' : 'Credit added';
  String get selectAllocation => isOm ? 'Kuusaa Hantoomii Filadhu' : 'Choose Allocation';
  String get creditModeHint => isOm
      ? 'Hanga kana kaabaatti haa turu; muddaa banaan irratti hin kennin.'
      : 'Hold the full amount as member credit — nothing applied to installments.';

  // ---- Phase 10 — schedule amount selection ------------------------------
  String get selectSchedule => isOm ? 'Sagantaa Filadhu' : 'Select Schedule';
  String get fromSchedule => isOm ? 'Hanga Ka Sagantaa' : 'Amount from Schedule';
  String get dueAmount => isOm ? 'Hanga Qabduu' : 'Due Amount';
  String get addMore => isOm ? 'Sagantaa Dabali' : 'Add More';
  String get removeSchedule => isOm ? 'Sagantaa Haqi' : 'Remove Schedule';
  String get schedulePaymentSummary => isOm ? 'Xaqqii Kaffaltii Sagantaawwan' : 'Schedule Payment Summary';
  String get totalAmount => isOm ? 'Hanga Waliigalaa' : 'Total Amount';
}
