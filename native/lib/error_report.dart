import 'dart:async';
import 'dart:convert';
import 'dart:io';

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

class Reporter {
  final Site site;
  Reporter(this.site);
  final _seen = <Issue, DateTime>{};
  Map<String, String> payload(Issue issue, Uri page) => {
    'kind': 'native',
    'app': site.store ? 'store' : 'employee',
    'version': '1.0.29',
    'path': section(page),
    'code': issue.code,
  };
  void report(Issue issue, Uri page) {
    final now = DateTime.now();
    if (_seen[issue]?.isAfter(now.subtract(const Duration(seconds: 30))) ??
        false) {
      return;
    }
    _seen[issue] = now;
    unawaited(_post(payload(issue, page)));
  }

  Future<void> _post(Map<String, String> body) async {
    HttpClient? client;
    try {
      client = HttpClient()..connectionTimeout = const Duration(seconds: 4);
      final request = await client
          .postUrl(Uri.https(site.host, '/api/monitor/errors'))
          .timeout(const Duration(seconds: 5));
      request.followRedirects = false;
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode(body));
      final response = await request.close().timeout(
        const Duration(seconds: 5),
      );
      await response.drain<void>().timeout(const Duration(seconds: 3));
    } catch (_) {
      /* Reporting must never trigger another report. */
    } finally {
      client?.close(force: true);
    }
  }
}
