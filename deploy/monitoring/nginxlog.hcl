listen {
  address = "0.0.0.0"
  port = 4040
  metrics_endpoint = "/metrics"
}
namespace "sanpay_nginx" {
  format = "\"$request\" $status $body_bytes_sent $request_time"
  source {
    files = ["/var/log/sanpay/metrics.log"]
  }
  histogram_buckets = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
}
