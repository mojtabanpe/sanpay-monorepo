import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:sentry/sentry.dart';

import 'policy.dart';

enum Issue {
  flutter,
  asyncError,
  init,
  network,
  timeout,
  http,
  tls,
  nav,
  camera,
  browser,
  webview;

  String get code => this == Issue.asyncError ? 'ASYNC' : name.toUpperCase();
}

const nativeVersion = '1.0.40';

class Reporter {
  final Site site;
  final SentryClient? _client;
  final _seen = <Issue, DateTime>{};

  Reporter(
    this.site, {
    String dsn = const String.fromEnvironment('GLITCHTIP_DSN'),
    bool release = kReleaseMode,
    String environment = const String.fromEnvironment(
      'GLITCHTIP_ENVIRONMENT',
      defaultValue: 'production',
    ),
    SentryClient Function(SentryOptions)? createClient,
  }) : _client = _configure(site, dsn, release, environment, createClient);

  static SentryClient? _configure(
    Site site,
    String dsn,
    bool release,
    String environment,
    SentryClient Function(SentryOptions)? createClient,
  ) {
    if (!release ||
        environment != 'production' ||
        !RegExp(
          r'^https://[a-zA-Z0-9_]{8,128}@glitch\.sanpai\.ir/[1-9][0-9]*/?$',
        ).hasMatch(dsn)) {
      return null;
    }
    try {
      // A standalone client avoids global hooks, automatic context and duplicate events.
      final options = SentryOptions(dsn: dsn)
        ..debug = false
        ..sendDefaultPii = false
        ..sendClientReports = false
        ..attachStacktrace = false
        ..beforeSend = (event, _) {
          final code = event.tags?['code'];
          final path = event.tags?['path'];
          if (code == null ||
              !Issue.values.any((issue) => issue.code == code) ||
              path == null ||
              !const {'home', 'login', 'qr', 'upg', 'other'}.contains(path)) {
            return null;
          }
          final app = site.store ? 'store' : 'employee';
          // Rebuild instead of trying to redact arbitrary SDK fields.
          return SentryEvent(
            eventId: event.eventId,
            environment: 'production',
            release: 'sanpay-flutter@$nativeVersion',
            platform: 'dart',
            level: SentryLevel.error,
            message: SentryMessage('native $code'),
            fingerprint: [app, code, path],
            tags: {'app': app, 'code': code, 'path': path},
          );
        };
      return createClient == null
          ? SentryClient(options)
          : createClient(options);
    } catch (_) {
      return null;
    }
  }

  Map<String, String> payload(Issue issue, Uri page) => {
    'path': section(page),
    'code': issue.code,
  };

  void report(Issue issue, Uri page) {
    final client = _client;
    if (client == null) return;
    final now = DateTime.now();
    if (_seen[issue]?.isAfter(now.subtract(const Duration(seconds: 30))) ??
        false) {
      return;
    }
    _seen[issue] = now;
    unawaited(_send(client, issue, page));
  }

  Future<void> _send(SentryClient client, Issue issue, Uri page) async {
    try {
      await client.captureEvent(
        SentryEvent(
          tags: payload(issue, page),
          message: SentryMessage('native ${issue.code}'),
        ),
      );
    } catch (_) {
      // Monitoring must never trigger the failure screen.
    }
  }
}
