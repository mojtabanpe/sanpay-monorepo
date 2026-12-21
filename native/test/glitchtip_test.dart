import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sanpay_mobile/error_report.dart';
import 'package:sanpay_mobile/policy.dart';
import 'package:sentry/sentry.dart';

void main() {
  const dsn = 'https://fixtureonly@glitch.sanpai.ir/23';
  const site = Site(false, '');
  final page = Uri.parse('https://sanpai.ir/upg/PRIVATE?token=PRIVATE#PRIVATE');
  test(
    'unconfigured, non-production and unsafe DSNs never construct a client',
    () {
      var count = 0;
      for (final (url, release, environment) in [
        ('', true, 'production'),
        (dsn, false, 'production'),
        (dsn, true, 'staging'),
        (dsn.replaceFirst('https', 'http'), true, 'production'),
        ('$dsn?token=PRIVATE', true, 'production'),
        (dsn.replaceFirst('@', ':PRIVATE@'), true, 'production'),
        (dsn.replaceFirst('.ir', '.ir.invalid'), true, 'production'),
      ]) {
        Reporter(
          site,
          dsn: url,
          release: release,
          environment: environment,
          createClient: (_) {
            count++;
            throw StateError('unexpected client');
          },
        ).report(Issue.flutter, page);
      }
      expect(count, 0);
    },
  );

  for (final store in [false, true]) {
    test('only safe fields leave the SDK, store=$store', () async {
      final sent = Completer<http.Request>();
      var count = 0;
      late SentryOptions options;
      final reporter = Reporter(
        Site(store, ''),
        release: true,
        dsn: dsn,
        createClient: (o) {
          options = o;
          o.compressPayload = false;
          o.httpClient = MockClient((request) async {
            count++;
            if (!sent.isCompleted) sent.complete(request);
            return http.Response('{}', 200);
          });
          return SentryClient(o);
        },
      );
      final issue = store ? Issue.asyncError : Issue.flutter;
      reporter.report(issue, page);
      reporter.report(issue, page);
      final request = await sent.future.timeout(const Duration(seconds: 5));
      expect(
        request.url.toString(),
        'https://glitch.sanpai.ir/api/23/envelope/',
      );
      expect(request.body, isNot(contains('PRIVATE')));
      final event = jsonDecode(const LineSplitter().convert(request.body)[2]);
      expect(event['environment'], 'production');
      expect(event['tags'], {
        'app': store ? 'store' : 'employee',
        'path': 'upg',
        'code': issue.code,
      });
      expect(event['release'], 'sanpay-flutter@$nativeVersion');
      const secret =
          'Authorization: Bearer PRIVATE 09120000000 1234567812345678 supplier';
      final clean = await options.beforeSend!(
        SentryEvent(
          tags: {'code': 'FLUTTER', 'path': 'home', 'provider': secret},
          message: SentryMessage(secret),
          user: SentryUser(id: secret),
          transaction: secret,
        ),
        Hint(),
      );
      expect(clean, isNotNull);
      expect(
        jsonEncode(clean!.toJson()),
        isNot(
          matches(
            'PRIVATE|Authorization|09120000000|1234567812345678|supplier',
          ),
        ),
      );
      expect(
        await options.beforeSend!(
          SentryEvent(tags: {'code': 'PRIVATE', 'path': 'home'}),
          Hint(),
        ),
        isNull,
      );
      expect(count, 1);
    });
  }
}
