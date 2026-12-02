package app

// metricsLimit is event-log.ts · DEFAULT_QUERY_LIMIT: the Activity panel reads
// the newest this many (and one more, to know there were more). The panel is
// p1_metrics_view.go; its numbers are p1_metrics_logic.go.
const metricsLimit = 2000
