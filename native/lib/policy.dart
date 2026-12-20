class Site {
  final bool store;
  final String paymentHost;
  const Site(this.store, this.paymentHost);
  String get host => store ? 'store.sanpai.ir' : 'sanpai.ir';
  Uri get start => Uri.https(host, store ? '/' : '/home');
  bool _safe(Uri u) =>
      u.scheme == 'https' &&
      u.userInfo.isEmpty &&
      u.port == 443 &&
      !u.authority.contains('@');
  bool owns(Uri u) => _safe(u) && u.host == host;
  bool payment(Uri u) =>
      !store &&
      _safe(u) &&
      paymentHost.isNotEmpty &&
      u.host == paymentHost &&
      !u.hasQuery &&
      !u.hasFragment &&
      RegExp(r'^/payments/[a-zA-Z0-9_-]{1,128}/redirect/?$').hasMatch(u.path);
  bool accepts(Uri u) =>
      owns(u) &&
      (store
          ? u.path == '/qr' || u.path.startsWith('/qr/')
          : RegExp(r'^/upg/[a-zA-Z0-9_-]{1,128}(/result)?/?$')
                .hasMatch(u.path));
}

String section(Uri u) {
  final first = u.pathSegments.firstOrNull;
  return const {'login', 'home', 'qr', 'upg'}.contains(first)
      ? first!
      : 'other';
}
