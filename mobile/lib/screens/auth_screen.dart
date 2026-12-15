import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/api_client.dart';

class AuthScreen extends StatefulWidget {
  final ApiClient api;
  final VoidCallback onAuthenticated;

  const AuthScreen({
    super.key,
    required this.api,
    required this.onAuthenticated,
  });

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  bool _isRegister = false;
  bool _loading = false;
  bool _obscurePass = true;
  late bool _remember;
  String? _error;

  late final TextEditingController _emailCtrl;
  late final TextEditingController _passCtrl;
  final _inviteCtrl = TextEditingController();
  late final TextEditingController _serverCtrl;

  @override
  void initState() {
    super.initState();
    _remember = widget.api.rememberLogin;
    _emailCtrl = TextEditingController(text: widget.api.savedEmail ?? '');
    _passCtrl = TextEditingController(text: widget.api.savedPassword ?? '');
    _serverCtrl = TextEditingController(text: widget.api.baseUrl);
  }

  @override
  void dispose() {
    _emailCtrl.dispose();
    _passCtrl.dispose();
    _inviteCtrl.dispose();
    _serverCtrl.dispose();
    super.dispose();
  }

  Future<void> _editServerUrl() async {
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: const Color(0xFF0F172A),
        title: const Text('Server API URL'),
        content: TextField(
          controller: _serverCtrl,
          decoration: const InputDecoration(
            labelText: 'Backend URL',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () {
              _serverCtrl.text = ApiClient.defaultBaseUrl;
              Navigator.pop(ctx);
            },
            child: const Text('Reset Default'),
          ),
          FilledButton(
            onPressed: () async {
              await widget.api.setServerUrl(_serverCtrl.text);
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  Future<void> _submit() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      await widget.api.setServerUrl(_serverCtrl.text);
      if (_isRegister) {
        await widget.api.registerWithInvite(
          _emailCtrl.text,
          _passCtrl.text,
          _inviteCtrl.text,
        );
      } else {
        await widget.api.login(_emailCtrl.text, _passCtrl.text);
      }
      await widget.api.saveCredentials(
        email: _emailCtrl.text,
        password: _passCtrl.text,
        remember: _remember,
      );
      TextInput.finishAutofillContext();
      widget.onAuthenticated();
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Container(
              constraints: const BoxConstraints(maxWidth: 420),
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                color: const Color(0xFF0F172A),
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: const Color(0xFF1E293B)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      const Icon(Icons.cloud_done_rounded, color: Color(0xFF38BDF8), size: 32),
                      const SizedBox(width: 10),
                      const Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Dshare 5TB Cloud',
                              style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                            ),
                            Text(
                              'Invite-only private vault',
                              style: TextStyle(fontSize: 12, color: Color(0xFF94A3B8)),
                            ),
                          ],
                        ),
                      ),
                      IconButton(
                        tooltip: 'Server Settings',
                        icon: const Icon(Icons.tune, size: 18, color: Color(0xFF64748B)),
                        onPressed: _editServerUrl,
                      ),
                    ],
                  ),
                  const SizedBox(height: 18),
                  SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment(value: false, label: Text('Sign In')),
                      ButtonSegment(value: true, label: Text('Use Invite')),
                    ],
                    selected: {_isRegister},
                    onSelectionChanged: (s) => setState(() => _isRegister = s.first),
                  ),
                  const SizedBox(height: 16),
                  AutofillGroup(
                    child: Column(
                      children: [
                        TextField(
                          controller: _emailCtrl,
                          keyboardType: TextInputType.emailAddress,
                          autofillHints: const [AutofillHints.email, AutofillHints.username],
                          decoration: const InputDecoration(
                            labelText: 'Email',
                            border: OutlineInputBorder(),
                          ),
                        ),
                        const SizedBox(height: 12),
                        TextField(
                          controller: _passCtrl,
                          obscureText: _obscurePass,
                          autofillHints: const [AutofillHints.password],
                          decoration: InputDecoration(
                            labelText: 'Password',
                            border: const OutlineInputBorder(),
                            suffixIcon: IconButton(
                              icon: Icon(
                                _obscurePass ? Icons.visibility : Icons.visibility_off,
                              ),
                              onPressed: () => setState(() => _obscurePass = !_obscurePass),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 4),
                  CheckboxListTile(
                    value: _remember,
                    onChanged: (v) => setState(() => _remember = v ?? true),
                    contentPadding: EdgeInsets.zero,
                    controlAffinity: ListTileControlAffinity.leading,
                    title: const Text(
                      'Remember login info (stay pre-filled after sign out)',
                      style: TextStyle(fontSize: 12, color: Color(0xFFCBD5E1)),
                    ),
                  ),
                  if (_isRegister) ...[
                    const SizedBox(height: 12),
                    TextField(
                      controller: _inviteCtrl,
                      decoration: const InputDecoration(
                        labelText: 'Invite Code',
                        border: OutlineInputBorder(),
                      ),
                    ),
                  ],
                  if (_error != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      _error!,
                      style: const TextStyle(color: Color(0xFFFDA4AF), fontSize: 12),
                    ),
                  ],
                  const SizedBox(height: 16),
                  FilledButton(
                    onPressed: _loading ? null : _submit,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      child: Text(
                        _loading
                            ? 'Please wait...'
                            : (_isRegister ? 'Create Account' : 'Unlock Vault'),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
