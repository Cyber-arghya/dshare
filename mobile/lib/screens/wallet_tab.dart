import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../services/api_client.dart';
import '../services/update_service.dart';
import 'home_shell.dart';

class WalletTab extends StatefulWidget {
  final ApiClient api;
  final Map<String, dynamic> user;
  final VoidCallback onProfileChanged;

  const WalletTab({
    super.key,
    required this.api,
    required this.user,
    required this.onProfileChanged,
  });

  @override
  State<WalletTab> createState() => _WalletTabState();
}

class _WalletTabState extends State<WalletTab> {
  final _toUidCtrl = TextEditingController();
  final _amtCtrl = TextEditingController();
  final _noteCtrl = TextEditingController();
  bool _sending = false;
  bool _requestingData = false;
  bool _checkingUpdate = false;
  String _appVersion = '...';
  Map<String, dynamic>? _exportReq;
  String? _msg;
  String? _err;

  @override
  void initState() {
    super.initState();
    _loadExport();
    _loadVersion();
  }

  Future<void> _loadVersion() async {
    try {
      final v = await UpdateService().getCurrentVersion();
      if (mounted) setState(() => _appVersion = v);
    } catch (_) {}
  }

  @override
  void dispose() {
    _toUidCtrl.dispose();
    _amtCtrl.dispose();
    _noteCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadExport() async {
    try {
      final res = await widget.api.getJson('/account/export-request');
      setState(() => _exportReq = res['request'] as Map<String, dynamic>?);
    } catch (_) {}
  }

  Future<void> _sendBalance() async {
    final amt = int.tryParse(_amtCtrl.text.trim()) ?? 0;
    if (_toUidCtrl.text.trim().isEmpty || amt <= 0) return;
    setState(() {
      _sending = true;
      _msg = null;
      _err = null;
    });
    try {
      await widget.api.postJson('/billing/transfer', {
        'to_uid': _toUidCtrl.text.trim(),
        'amount_bdt': amt,
        if (_noteCtrl.text.trim().isNotEmpty) 'note': _noteCtrl.text.trim(),
      });
      _toUidCtrl.clear();
      _amtCtrl.clear();
      _noteCtrl.clear();
      widget.onProfileChanged();
      setState(() => _msg = 'Transferred ৳$amt BDT!');
    } catch (e) {
      setState(() => _err = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final uid = (widget.user['uid_code'] ?? '').toString();
    final wallet = widget.user['wallet_balance_bdt'] ?? 0;
    final status = (widget.user['billing_status'] ?? 'free').toString().toUpperCase();

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          color: const Color(0xFF0F172A),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Wallet Balance', style: TextStyle(color: Color(0xFF94A3B8))),
                    if (uid.isNotEmpty)
                      ActionChip(
                        label: Text(uid),
                        avatar: const Icon(Icons.copy, size: 14),
                        onPressed: () {
                          Clipboard.setData(ClipboardData(text: uid));
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text('Copied UID $uid')),
                          );
                        },
                      ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  '৳$wallet BDT',
                  style: const TextStyle(
                    fontSize: 28,
                    fontWeight: FontWeight.bold,
                    color: Color(0xFF6EE7B7),
                  ),
                ),
                const SizedBox(height: 4),
                Text('Plan: $status', style: const TextStyle(fontSize: 12, color: Color(0xFF94A3B8))),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        if (_msg != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(_msg!, style: const TextStyle(color: Color(0xFF6EE7B7))),
          ),
        if (_err != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(_err!, style: const TextStyle(color: Color(0xFFFDA4AF))),
          ),
        Card(
          color: const Color(0xFF0F172A),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text('Send Wallet Balance', style: TextStyle(fontWeight: FontWeight.bold)),
                const SizedBox(height: 10),
                TextField(
                  controller: _toUidCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Recipient UID (e.g. DS-1002) or Email',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _amtCtrl,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Amount (BDT)',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _noteCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Note (optional)',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: _sending ? null : _sendBalance,
                  icon: const Icon(Icons.send),
                  label: Text(_sending ? 'Sending...' : 'Send Balance'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          color: const Color(0xFF0F172A),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Request My Data', style: TextStyle(fontWeight: FontWeight.bold)),
                const SizedBox(height: 6),
                const Text(
                  'Request a full Google Drive download link from the 5TB Vault Owner.',
                  style: TextStyle(fontSize: 12, color: Color(0xFF94A3B8)),
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  children: [
                    FilledButton(
                      onPressed: (_requestingData || _exportReq?['status'] == 'pending')
                          ? null
                          : () async {
                              setState(() => _requestingData = true);
                              try {
                                await widget.api.postJson('/account/export-request', {});
                                await _loadExport();
                              } finally {
                                if (mounted) setState(() => _requestingData = false);
                              }
                            },
                      child: Text(
                        _exportReq?['status'] == 'pending'
                            ? 'Pending Admin...'
                            : 'Request My Data',
                      ),
                    ),
                    if (_exportReq?['status'] == 'ready' && _exportReq?['drive_url'] != null)
                      OutlinedButton.icon(
                        onPressed: () => launchUrl(
                          Uri.parse(_exportReq!['drive_url'].toString()),
                          mode: LaunchMode.externalApplication,
                        ),
                        icon: const Icon(Icons.download),
                        label: const Text('Download Drive Link'),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          color: const Color(0xFF0F172A),
          child: ListTile(
            leading: const Icon(Icons.key, color: Color(0xFF38BDF8)),
            title: const Text('Account Password'),
            subtitle: const Text('Update your Dshare login password', style: TextStyle(fontSize: 12)),
            trailing: OutlinedButton(
              onPressed: () async {
                final curCtrl = TextEditingController();
                final newCtrl = TextEditingController();
                final ok = await showDialog<bool>(
                  context: context,
                  builder: (ctx) => AlertDialog(
                    backgroundColor: const Color(0xFF0F172A),
                    title: const Text('Change Password'),
                    content: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        TextField(
                          controller: curCtrl,
                          obscureText: true,
                          decoration: const InputDecoration(labelText: 'Current Password', border: OutlineInputBorder()),
                        ),
                        const SizedBox(height: 10),
                        TextField(
                          controller: newCtrl,
                          obscureText: true,
                          decoration: const InputDecoration(labelText: 'New Password (min 8 chars)', border: OutlineInputBorder()),
                        ),
                      ],
                    ),
                    actions: [
                      TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                      FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Update')),
                    ],
                  ),
                );
                if (ok != true) return;
                try {
                  await widget.api.postJson('/auth/change-password', {
                    'current_password': curCtrl.text,
                    'new_password': newCtrl.text,
                  });
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text('Password updated!')),
                    );
                  }
                } catch (e) {
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('Password error: $e')),
                    );
                  }
                }
              },
              child: const Text('Change'),
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          color: const Color(0xFF0F172A),
          child: ListTile(
            leading: const Icon(Icons.system_update, color: Color(0xFF38BDF8)),
            title: const Text('App Updates'),
            subtitle: Text('Installed: v$_appVersion', style: const TextStyle(fontSize: 12)),
            trailing: OutlinedButton(
              onPressed: _checkingUpdate
                  ? null
                  : () async {
                      setState(() => _checkingUpdate = true);
                      try {
                        final info = await UpdateService().checkForUpdate();
                        if (!context.mounted) return;
                        if (info == null) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text('You are on the latest version (v$_appVersion).')),
                          );
                        } else {
                          await showAppUpdateDialog(context, info);
                        }
                      } catch (e) {
                        if (context.mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text('Update check failed: $e')),
                          );
                        }
                      } finally {
                        if (mounted) setState(() => _checkingUpdate = false);
                      }
                    },
              child: Text(_checkingUpdate ? 'Checking...' : 'Check Now'),
            ),
          ),
        ),
      ],
    );
  }
}
