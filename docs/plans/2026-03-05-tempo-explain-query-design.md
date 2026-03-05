# Tempo Explain Query — Design Document

**Date:** 2026-03-05
**Scope:** Full-stack — Tempo backend + Grafana frontend
**Query types:** TraceQL search traces, TraceQL metrics (rate, count_over_time, etc.)

---

## Overview

Add "Explain query" support to the Tempo explore panel in Grafana. When toggled, the UI calls a new Tempo backend endpoint that returns the logical query plan for the given TraceQL query — without executing it. The plan is then rendered as a tree in the query editor UI.

---

## Background

The Tempo codebase already builds a logical plan tree internally at the querier level:

- `pkg/traceql/plan.go` — defines `PlanNode` interface and all node types: `TraceScanNode`, `ResourceScanNode`, `InstrumentationScopeScanNode`, `SpanScanNode`, `EventScanNode`, `LinkScanNode`, `SpansetFilterNode`, `GroupByNode`, `CoalesceNode`, `SpansetRelationNode`, `ProjectNode`, `RateNode`, `CountOverTimeNode`
- `pkg/traceql/plan_builder.go` — `BuildSearchTracePlan(expr)` for search traces, `BuildPlan(expr, req)` for metrics queries
- Each node has `String()` (human-readable description) and `Children()` (tree traversal)

The querier uses these plans internally but never exposes them via HTTP. This feature surfaces them.

---

## API Design

### New endpoint

```
GET /api/explain?q=<traceql>&start=<unix_seconds>&end=<unix_seconds>
```

- `q` (required): URL-encoded TraceQL query string
- `start`, `end` (optional): Unix timestamps; passed to `BuildPlan` for metrics nodes that embed time parameters

**Query type detection:** uses the same `isMetricsQuery(q)` regex as the existing `runTraceQlQuery` handler — checks for `rate`, `count_over_time`, `avg_over_time`, etc.

### Response format

Plain JSON (no protobuf). Recursive tree structure:

```json
{
  "plan": {
    "name": "RateNode",
    "detail": "Rate by(resource.service.name)",
    "children": [
      {
        "name": "SpansetFilterNode",
        "detail": "SpansetFilter({status=error})",
        "children": [
          {
            "name": "TraceScanNode",
            "detail": "TraceScan(filter=[duration > 100ms])[allConds=false]",
            "children": [
              {
                "name": "ResourceScanNode",
                "detail": "ResourceScan(filter=[resource.service.name = \"myapp\"])",
                "children": [...]
              }
            ]
          }
        ]
      }
    ]
  }
}
```

Fields:
- `name`: Go type name of the plan node (e.g., `"RateNode"`)
- `detail`: output of `node.String()` — human-readable description with conditions
- `children`: child nodes (omitted if empty)

### Error responses

| Condition | HTTP Status | Body |
|---|---|---|
| Missing `q` param | 400 | `{"error": "q parameter is required"}` |
| Parse error | 400 | `{"error": "<parse error message>"}` |
| Plan build error | 500 | `{"error": "<error message>"}` |

---

## Tempo Backend Changes

### Files to create

**`modules/frontend/explain_handler.go`**
- `newExplainHTTPHandler(logger)` — returns an `http.Handler`
- Parses request: extracts `q`, `start`, `end`
- Calls `traceql.Parse(q)` to get `*RootExpr`
- Detects metrics vs search using `isMetricsQuery(q)` (or equivalent)
- Calls `BuildPlan(expr, req)` or `BuildSearchTracePlan(expr)`
- Walks the resulting `PlanNode` tree, building `ExplainNode` structs via `Children()` + `String()`
- Returns JSON response

### Files to modify

**`pkg/api/http.go`**
- Add `PathExplain = "/api/explain"` path constant
- Add `ExplainResponse` and `ExplainNode` structs
- Add `ParseExplainRequest(r *http.Request)` function

**`modules/frontend/frontend.go`**
- Register the new route: `PathExplain → newExplainHTTPHandler(...)`

---

## Grafana Frontend Changes

### New file

**`public/app/plugins/datasource/tempo/traceql/ExplainPanel.tsx`**
- `ExplainPanel` component: takes `ExplainNode` root, renders recursive collapsible tree
- Each node: bold `name`, then `detail` text; indented children
- Loading state while fetch is in progress
- Error state showing `Alert` component on API failure

### Modified files

**`public/app/plugins/datasource/tempo/datasource.ts`**
- Add `explainQuery(query: string, range?: TimeRange): Promise<ExplainResponse>` method
- Calls `this.getResource('api/explain', { q: query, start, end })`

**`public/app/plugins/datasource/tempo/traceql/QueryEditor.tsx`**
- Add "Explain query" toggle (`QueryHeaderSwitch` from `@grafana/plugin-ui`)
- Toggle state persisted in `localStorage` with key `TempoQueryEditorExplainDefault`
- When toggled on and query is non-empty: call `datasource.explainQuery()`, pass result to `ExplainPanel`
- Re-fetch plan when query string changes (debounced)

**`public/app/plugins/datasource/tempo/SearchTraceQLEditor/TraceQLSearch.tsx`**
- Same "Explain query" toggle
- Explain query is derived from `traceQlQuery` state (already computed from filters)
- Same `ExplainPanel` component rendered below the raw query display

**`public/app/plugins/datasource/tempo/types.ts`**
- Add `ExplainNode` and `ExplainResponse` TypeScript interfaces

---

## Data Flow

```
User toggles "Explain query"
  → frontend calls datasource.explainQuery(queryString, range)
    → GET /api/explain?q=<traceql>&start=<t>&end=<t>
      → Tempo: parse query
      → Tempo: detect metrics vs search
      → Tempo: BuildPlan() or BuildSearchTracePlan()
      → Tempo: walk PlanNode tree → ExplainNode JSON
      → HTTP 200 JSON response
    → ExplainPanel renders tree
```

---

## Out of Scope

- Execution statistics (inspected bytes, blocks searched) — those come from query execution, not plan building
- Streaming explain (plan is returned in one shot)
- Explain for `serviceMap`, `upload`, or `traceId` query types
- Changes to Grafana's Go backend plugin (explain uses `getResource` directly, bypassing the plugin query path)
