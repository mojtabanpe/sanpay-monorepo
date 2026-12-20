import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sanpay_mobile/policy.dart';
import 'package:sanpay_mobile/main.dart' show Failure;
import 'package:sanpay_mobile/error_report.dart';

void main() {
  const employee = Site(false, 'pay.example');
  const store = Site(true, 'pay.example');
  test('isolated origins and verified return links', () {
    expect(
      employee.accepts(Uri.parse('https://sanpai.ir/upg/abc-123/result')),
      isTrue,
    );
    expect(
      store.accepts(Uri.parse('https://store.sanpai.ir/qr?id=test')),
      isTrue,
    );
    for (final url in [
      'https://store.sanpai.ir/qr',
      'https://admin.sanpai.ir',
      'http://sanpai.ir',
      'https://sanpai.ir.evil.invalid',
      'https://test@sanpai.ir',
      'https://sanpai.ir:444',
      'intent://sanpai.ir',
      'javascript:void(0)',
    ]) {
      expect(employee.owns(Uri.parse(url)), isFalse);
    }
    expect(
      employee.accepts(Uri.parse('https://sanpai.ir/api/upg/callback/x')),
      isFalse,
    );
  });
  test('payments require exact HTTPS destination and path', () {
    final u = Uri.parse('https://pay.example/payments/a-b/redirect');
    expect(employee.payment(u), isTrue);
    expect(store.payment(u), isFalse);
    expect(employee.payment(u.replace(host: 'pay.example.bad')), isFalse);
    expect(employee.payment(u.replace(query: 'next=bad')), isFalse);
    expect(employee.payment(u.replace(path: '/other')), isFalse);
  });
  test('no dynamic values leave the device in diagnostics', () {
    final payload = Reporter(employee).payload(
      Issue.network,
      Uri.parse('https://sanpai.ir/upg/PRIVATE/result?token=PRIVATE#PRIVATE'),
    );
    expect(payload['path'], 'upg');
    expect(payload.toString(), isNot(contains('PRIVATE')));
  });
  testWidgets('a visible code and user-controlled retry', (tester) async {
    var retried = false;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: Failure(Issue.network, () => retried = true)),
      ),
    );
    expect(find.textContaining('SP-NETWORK'), findsOneWidget);
    await tester.tap(find.text('تلاش دوباره'));
    expect(retried, isTrue);
  });
}
