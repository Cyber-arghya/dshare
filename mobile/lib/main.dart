import 'package:flutter/material.dart';
import 'screens/auth_screen.dart';
import 'screens/home_shell.dart';
import 'services/api_client.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const DshareApp());
}

class DshareApp extends StatefulWidget {
  const DshareApp({super.key});

  @override
  State<DshareApp> createState() => _DshareAppState();
}

class _DshareAppState extends State<DshareApp> {
  final _api = ApiClient();
  bool _ready = false;
  Map<String, dynamic>? _user;

  @override
  void initState() {
    super.initState();
    _boot();
  }

  Future<void> _boot() async {
    await _api.init();
    if (_api.token != null && _api.token!.isNotEmpty) {
      await _loadProfile();
    }
    if (mounted) setState(() => _ready = true);
  }

  Future<void> _loadProfile() async {
    try {
      final me = await _api.getMe();
      if (mounted) setState(() => _user = me);
    } catch (_) {
      await _api.saveToken(null);
      if (mounted) setState(() => _user = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Dshare 5TB Cloud',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark(useMaterial3: true).copyWith(
        scaffoldBackgroundColor: const Color(0xFF020617),
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF0EA5E9),
          brightness: Brightness.dark,
        ),
      ),
      home: !_ready
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : _user == null
              ? AuthScreen(api: _api, onAuthenticated: _loadProfile)
              : HomeShell(
                  api: _api,
                  user: _user!,
                  onRefreshProfile: _loadProfile,
                  onLogout: () => setState(() => _user = null),
                ),
    );
  }
}
