import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:local_auth/local_auth.dart';
import '../../core/di/service_locator.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/token_storage.dart';
import '../../core/theme/app_theme.dart';
import 'auth_cubit.dart';

class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> with SingleTickerProviderStateMixin {
  late final AnimationController _anim;
  late final Animation<double> _fade;
  late final Animation<double> _scale;
  bool _biometricFailed = false;

  @override
  void initState() {
    super.initState();
    _anim = AnimationController(vsync: this, duration: const Duration(milliseconds: 450));
    _fade = CurvedAnimation(parent: _anim, curve: Curves.easeOut);
    _scale = Tween<double>(begin: 0.90, end: 1.0).animate(CurvedAnimation(parent: _anim, curve: Curves.easeOutBack));
    _anim.forward();
    _boot();
  }

  @override
  void dispose() {
    _anim.dispose();
    super.dispose();
  }

  Future<void> _boot() async {
    setState(() => _biometricFailed = false);
    final storage = sl<TokenStorage>();
    final bioEnabled = await storage.isBiometricEnabled();
    if (bioEnabled) {
      try {
        final localAuth = LocalAuthentication();
        final canCheck = await localAuth.canCheckBiometrics || await localAuth.isDeviceSupported();
        if (canCheck) {
          final ok = await localAuth.authenticate(
            localizedReason: 'Unlock MembaPay Admin',
            options: const AuthenticationOptions(biometricOnly: false),
          );
          if (!ok && mounted) {
            setState(() => _biometricFailed = true);
            return;
          }
        }
      } catch (_) {}
    }
    if (mounted) {
      await context.read<AuthCubit>().checkSession();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context.watch<LocaleCubit>().state);
    return Scaffold(
      backgroundColor: AppColors.primaryNavy,
      body: SafeArea(
        child: Center(
          child: FadeTransition(
            opacity: _fade,
            child: ScaleTransition(
              scale: _scale,
              child: Padding(
                padding: const EdgeInsets.all(AppSpacing.xl),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 96,
                      height: 96,
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(24),
                        border: Border.all(color: Colors.white.withValues(alpha: 0.25), width: 1.5),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Image.asset('assets/images/app_logo.png', fit: BoxFit.cover),
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    Text(
                      s.appTitle,
                      style: AppTypography.display.copyWith(color: Colors.white, letterSpacing: -0.5),
                    ),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      s.tagline,
                      textAlign: TextAlign.center,
                      style: AppTypography.body.copyWith(color: Colors.white.withValues(alpha: 0.72)),
                    ),
                    const SizedBox(height: AppSpacing.xxl),
                    if (_biometricFailed) ...[
                      OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white,
                          side: BorderSide(color: Colors.white.withValues(alpha: 0.4)),
                        ),
                        onPressed: _boot,
                        icon: const Icon(Icons.fingerprint),
                        label: const Text('Unlock with Biometrics'),
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      TextButton(
                        onPressed: () => context.read<AuthCubit>().requirePassword(),
                        child: Text('Sign in with password', style: TextStyle(color: Colors.white.withValues(alpha: 0.8))),
                      ),
                    ] else
                      const SizedBox(
                        width: 24,
                        height: 24,
                        child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
