# Tempo Explain Query Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a `GET /api/explain` endpoint to Tempo and wire it into the Grafana Tempo explore panel for both TraceQL search and metrics queries.

**Architecture:** Tempo backend parses the TraceQL query and builds a logical plan tree using the existing `BuildSearchTracePlan`/`BuildPlan` functions, serializes the tree as JSON, and returns it. The Grafana frontend adds an "Explain query" toggle to `QueryEditor` and `TraceQLSearch` that calls `datasource.getResource('api/explain', ...)` and renders the plan tree.

**Tech Stack:** Go (Tempo backend), React/TypeScript (Grafana frontend), `encoding/json` for response serialization, `@grafana/plugin-ui` for `QueryHeaderSwitch`, Grafana `getResource` for HTTP calls.

---

## Part 1: Tempo Backend

### Task 1: Add path constant and JSON response types to Tempo API package

**Files:**
- Modify: `../tempo/pkg/api/http.go` (after line 83, before `PathOverrides`)

**Step 1: Add the path constant and response structs**

In `../tempo/pkg/api/http.go`, add after `PathMCP = "/api/mcp"` (line 83):

```go
PathExplain = "/api/explain"
```

Then at the bottom of the file (or in a new file `../tempo/pkg/api/explain.go`), add:

```go
// ExplainResponse is the JSON response for GET /api/explain.
type ExplainResponse struct {
    Plan *ExplainNode `json:"plan"`
}

// ExplainNode is a single node in the serialized logical plan tree.
type ExplainNode struct {
    Name     string         `json:"name"`
    Detail   string         `json:"detail"`
    Children []*ExplainNode `json:"children,omitempty"`
}

// ParseExplainRequest extracts the explain query params from an HTTP request.
// Returns query string, start (unix seconds), end (unix seconds), and any error.
func ParseExplainRequest(r *http.Request) (string, int64, int64, error) {
    q := r.URL.Query().Get(urlParamQuery)
    if q == "" {
        return "", 0, 0, fmt.Errorf("q parameter is required")
    }

    var start, end int64
    if s := r.URL.Query().Get(urlParamStart); s != "" {
        var err error
        start, err = strconv.ParseInt(s, 10, 64)
        if err != nil {
            return "", 0, 0, fmt.Errorf("invalid start parameter: %w", err)
        }
    }
    if e := r.URL.Query().Get(urlParamEnd); e != "" {
        var err error
        end, err = strconv.ParseInt(e, 10, 64)
        if err != nil {
            return "", 0, 0, fmt.Errorf("invalid end parameter: %w", err)
        }
    }

    return q, start, end, nil
}

// PlanNodeToExplainNode converts a traceql.PlanNode tree into a serializable ExplainNode tree.
// Import: "github.com/grafana/tempo/pkg/traceql"
func PlanNodeToExplainNode(n traceql.PlanNode) *ExplainNode {
    if n == nil {
        return nil
    }
    node := &ExplainNode{
        Name:   planNodeTypeName(n),
        Detail: n.String(),
    }
    for _, child := range n.Children() {
        node.Children = append(node.Children, PlanNodeToExplainNode(child))
    }
    return node
}

// planNodeTypeName returns the short Go type name of a PlanNode, e.g. "RateNode".
func planNodeTypeName(n traceql.PlanNode) string {
    t := fmt.Sprintf("%T", n)
    // Strip package prefix: "*traceql.RateNode" -> "RateNode"
    if i := strings.LastIndex(t, "."); i >= 0 {
        t = t[i+1:]
    }
    return strings.TrimPrefix(t, "*")
}
```

**Step 2: Verify the file compiles**

```bash
cd ../tempo && go build ./pkg/api/...
```

Expected: no errors.

**Step 3: Commit**

```bash
cd ../tempo
git add pkg/api/http.go pkg/api/explain.go   # whichever files were changed
git commit -m "feat(api): add PathExplain constant, ExplainResponse types, and ParseExplainRequest"
```

---

### Task 2: Write failing test for ParseExplainRequest

**Files:**
- Create: `../tempo/pkg/api/explain_test.go`

**Step 1: Write the failing test**

```go
package api

import (
    "net/http"
    "net/url"
    "testing"

    "github.com/stretchr/testify/require"
)

func TestParseExplainRequest(t *testing.T) {
    tests := []struct {
        name        string
        query       string
        wantQ       string
        wantStart   int64
        wantEnd     int64
        wantErr     bool
    }{
        {
            name:    "missing q param",
            query:   "",
            wantErr: true,
        },
        {
            name:    "only q param",
            query:   "?q={status=error}",
            wantQ:   "{status=error}",
            wantErr: false,
        },
        {
            name:      "q with start and end",
            query:     "?q={status=error}&start=1000&end=2000",
            wantQ:     "{status=error}",
            wantStart: 1000,
            wantEnd:   2000,
            wantErr:   false,
        },
        {
            name:    "invalid start",
            query:   "?q={status=error}&start=notanumber",
            wantErr: true,
        },
    }

    for _, tc := range tests {
        t.Run(tc.name, func(t *testing.T) {
            r := &http.Request{URL: mustParseURL("http://localhost" + tc.query)}
            q, start, end, err := ParseExplainRequest(r)
            if tc.wantErr {
                require.Error(t, err)
                return
            }
            require.NoError(t, err)
            require.Equal(t, tc.wantQ, q)
            require.Equal(t, tc.wantStart, start)
            require.Equal(t, tc.wantEnd, end)
        })
    }
}

func mustParseURL(s string) *url.URL {
    u, err := url.Parse(s)
    if err != nil {
        panic(err)
    }
    return u
}
```

**Step 2: Run test to verify it fails**

```bash
cd ../tempo && go test ./pkg/api/... -run TestParseExplainRequest -v
```

Expected: FAIL (function not yet implemented or file not found).

**Step 3: Run test after Task 1 implementation**

```bash
cd ../tempo && go test ./pkg/api/... -run TestParseExplainRequest -v
```

Expected: PASS.

**Step 4: Commit**

```bash
cd ../tempo
git add pkg/api/explain_test.go
git commit -m "test(api): add tests for ParseExplainRequest"
```

---

### Task 3: Create the explain HTTP handler

**Files:**
- Create: `../tempo/modules/frontend/explain_handler.go`

**Step 1: Write the failing test first**

Create `../tempo/modules/frontend/explain_handler_test.go`:

```go
package frontend

import (
    "encoding/json"
    "net/http"
    "net/http/httptest"
    "testing"

    "github.com/go-kit/log"
    "github.com/grafana/tempo/pkg/api"
    "github.com/stretchr/testify/require"
)

func TestExplainHandler_MissingQuery(t *testing.T) {
    handler := newExplainHTTPHandler(log.NewNopLogger())
    req := httptest.NewRequest(http.MethodGet, "/api/explain", nil)
    w := httptest.NewRecorder()
    handler.ServeHTTP(w, req)
    require.Equal(t, http.StatusBadRequest, w.Code)
}

func TestExplainHandler_InvalidQuery(t *testing.T) {
    handler := newExplainHTTPHandler(log.NewNopLogger())
    req := httptest.NewRequest(http.MethodGet, "/api/explain?q=!!!invalid!!!", nil)
    w := httptest.NewRecorder()
    handler.ServeHTTP(w, req)
    require.Equal(t, http.StatusBadRequest, w.Code)
}

func TestExplainHandler_SearchQuery(t *testing.T) {
    handler := newExplainHTTPHandler(log.NewNopLogger())
    req := httptest.NewRequest(http.MethodGet, "/api/explain?q=%7Bstatus%3Derror%7D", nil) // {status=error}
    w := httptest.NewRecorder()
    handler.ServeHTTP(w, req)

    require.Equal(t, http.StatusOK, w.Code)
    require.Equal(t, "application/json", w.Header().Get("Content-Type"))

    var resp api.ExplainResponse
    require.NoError(t, json.NewDecoder(w.Body).Decode(&resp))
    require.NotNil(t, resp.Plan)
    require.NotEmpty(t, resp.Plan.Name)
}

func TestExplainHandler_MetricsQuery(t *testing.T) {
    handler := newExplainHTTPHandler(log.NewNopLogger())
    // {status=error} | rate()
    req := httptest.NewRequest(http.MethodGet, "/api/explain?q=%7Bstatus%3Derror%7D+%7C+rate%28%29", nil)
    w := httptest.NewRecorder()
    handler.ServeHTTP(w, req)

    require.Equal(t, http.StatusOK, w.Code)

    var resp api.ExplainResponse
    require.NoError(t, json.NewDecoder(w.Body).Decode(&resp))
    require.NotNil(t, resp.Plan)
    // Metrics query root node should be a RateNode
    require.Equal(t, "RateNode", resp.Plan.Name)
}
```

**Step 2: Run test to verify it fails**

```bash
cd ../tempo && go test ./modules/frontend/... -run TestExplainHandler -v
```

Expected: FAIL (compile error — `newExplainHTTPHandler` undefined).

**Step 3: Write the handler implementation**

Create `../tempo/modules/frontend/explain_handler.go`:

```go
package frontend

import (
    "encoding/json"
    "net/http"

    "github.com/go-kit/log"
    "github.com/go-kit/log/level"

    "github.com/grafana/tempo/pkg/api"
    "github.com/grafana/tempo/pkg/traceql"
)

// newExplainHTTPHandler returns an HTTP handler for GET /api/explain.
// It parses the TraceQL query, builds the logical plan, and returns it as JSON.
// No query execution occurs — this is a pure plan-building operation.
func newExplainHTTPHandler(logger log.Logger) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        // Parse request params
        q, start, end, err := api.ParseExplainRequest(r)
        if err != nil {
            http.Error(w, `{"error":"`+err.Error()+`"}`, http.StatusBadRequest)
            return
        }

        // Parse TraceQL query
        expr, err := traceql.Parse(q)
        if err != nil {
            level.Warn(logger).Log("msg", "failed to parse TraceQL query for explain", "err", err)
            http.Error(w, `{"error":"failed to parse query: `+err.Error()+`"}`, http.StatusBadRequest)
            return
        }

        // Build the logical plan — detect metrics vs search via MetricsPipeline field
        var plan traceql.PlanNode
        if expr.MetricsPipeline != nil {
            // Metrics query: pass a minimal QueryRangeRequest with the time range
            req := metricsReqFromTimeRange(start, end)
            plan, err = traceql.BuildPlan(expr, req)
        } else {
            plan, err = traceql.BuildSearchTracePlan(expr)
        }
        if err != nil {
            level.Error(logger).Log("msg", "failed to build explain plan", "err", err)
            http.Error(w, `{"error":"failed to build plan: `+err.Error()+`"}`, http.StatusInternalServerError)
            return
        }

        resp := api.ExplainResponse{
            Plan: api.PlanNodeToExplainNode(plan),
        }

        w.Header().Set("Content-Type", "application/json")
        if encErr := json.NewEncoder(w).Encode(resp); encErr != nil {
            level.Error(logger).Log("msg", "failed to encode explain response", "err", encErr)
        }
    })
}

// metricsReqFromTimeRange builds a minimal QueryRangeRequest with just the time range,
// used to populate time-dependent fields (Start, End) in metrics plan nodes.
func metricsReqFromTimeRange(start, end int64) *tempopb.QueryRangeRequest {
    return &tempopb.QueryRangeRequest{
        Start: uint64(start) * uint64(time.Second),
        End:   uint64(end) * uint64(time.Second),
    }
}
```

Add the missing imports (`time`, `tempopb`) — the full import block:

```go
import (
    "encoding/json"
    "net/http"
    "time"

    "github.com/go-kit/log"
    "github.com/go-kit/log/level"

    "github.com/grafana/tempo/pkg/api"
    "github.com/grafana/tempo/pkg/tempopb"
    "github.com/grafana/tempo/pkg/traceql"
)
```

**Step 4: Run tests**

```bash
cd ../tempo && go test ./modules/frontend/... -run TestExplainHandler -v
```

Expected: all 4 tests PASS.

**Step 5: Commit**

```bash
cd ../tempo
git add modules/frontend/explain_handler.go modules/frontend/explain_handler_test.go
git commit -m "feat(frontend): add explain HTTP handler for TraceQL logical plan"
```

---

### Task 4: Register the explain route

**Files:**
- Modify: `../tempo/modules/frontend/frontend.go` (around line 53 — `QueryFrontend` struct)
- Modify: `../tempo/cmd/tempo/app/modules.go` (around line 503 — route registration)

**Step 1: Add ExplainHandler field to QueryFrontend struct**

In `../tempo/modules/frontend/frontend.go`, find the `QueryFrontend` struct (line 49) and add the field after `MCPHandler`:

```go
type QueryFrontend struct {
    TraceByIDHandler, TraceByIDHandlerV2, SearchHandler                                        http.Handler
    SearchTagsHandler, SearchTagsV2Handler, SearchTagsValuesHandler, SearchTagsValuesV2Handler http.Handler
    MetricsQueryInstantHandler, MetricsQueryRangeHandler                                       http.Handler
    MCPHandler                                                                                 http.Handler
    ExplainHandler                                                                             http.Handler  // NEW
    // ... rest unchanged
```

**Step 2: Instantiate the handler in `New()`**

In `../tempo/modules/frontend/frontend.go`, around line 249 where `f := &QueryFrontend{...}` is built, add:

```go
f := &QueryFrontend{
    // existing fields...
    ExplainHandler: newExplainHTTPHandler(logger),  // NEW
}
```

**Step 3: Register route in modules.go**

In `../tempo/cmd/tempo/app/modules.go`, after line 503 (`PathMCP` registration), add:

```go
// http explain endpoint
t.Server.HTTPRouter().Handle(addHTTPAPIPrefix(&t.cfg, api.PathExplain), base.Wrap(queryFrontend.ExplainHandler))
```

**Step 4: Build to verify**

```bash
cd ../tempo && go build ./...
```

Expected: no errors.

**Step 5: Commit**

```bash
cd ../tempo
git add modules/frontend/frontend.go cmd/tempo/app/modules.go
git commit -m "feat: register /api/explain route on the query frontend"
```

---

## Part 2: Grafana Frontend

### Task 5: Add TypeScript types and datasource method

**Files:**
- Modify: `public/app/plugins/datasource/tempo/types.ts`
- Modify: `public/app/plugins/datasource/tempo/datasource.ts`

**Step 1: Add types to types.ts**

In `public/app/plugins/datasource/tempo/types.ts`, after the last export (line 113), add:

```typescript
export interface ExplainNode {
  name: string;
  detail: string;
  children?: ExplainNode[];
}

export interface ExplainResponse {
  plan: ExplainNode;
}
```

**Step 2: Add `explainQuery` method to datasource.ts**

In `public/app/plugins/datasource/tempo/datasource.ts`, after the `metadataRequest` method (around line 871), add:

```typescript
async explainQuery(query: string, range?: TimeRange): Promise<ExplainResponse> {
  const params: Record<string, string | number> = { q: query };
  if (range) {
    params['start'] = Math.floor(range.from.valueOf() / 1000);
    params['end'] = Math.floor(range.to.valueOf() / 1000);
  }
  return this.getResource('api/explain', params);
}
```

Add `ExplainResponse` to the import from `./types` at the top of datasource.ts.

**Step 3: Write a test for the new method**

In `public/app/plugins/datasource/tempo/datasource.test.ts`, add after the existing `metadataRequest` tests (around line 333):

```typescript
describe('explainQuery', () => {
  it('calls api/explain with the query and time range', async () => {
    const ds = new TempoDatasource(defaultSettings);
    const mockResponse: ExplainResponse = {
      plan: { name: 'TraceScanNode', detail: 'TraceScan[allConds=false]' },
    };
    jest.spyOn(ds, 'getResource').mockResolvedValue(mockResponse);

    const range = {
      from: dateTime(new Date(2024, 0, 1, 0, 0, 0)),
      to: dateTime(new Date(2024, 0, 1, 1, 0, 0)),
      raw: { from: 'now-1h', to: 'now' },
    };
    const result = await ds.explainQuery('{status=error}', range);

    expect(ds.getResource).toHaveBeenCalledWith('api/explain', {
      q: '{status=error}',
      start: expect.any(Number),
      end: expect.any(Number),
    });
    expect(result).toEqual(mockResponse);
  });
});
```

Add `ExplainResponse` to the imports at the top of `datasource.test.ts`.

**Step 4: Run the test**

```bash
cd /Users/xiaoguang/work/repo/grafana/grafana
yarn jest public/app/plugins/datasource/tempo/datasource.test.ts --testNamePattern="explainQuery" --no-coverage
```

Expected: PASS.

**Step 5: Commit**

```bash
git add public/app/plugins/datasource/tempo/types.ts public/app/plugins/datasource/tempo/datasource.ts public/app/plugins/datasource/tempo/datasource.test.ts
git commit -m "feat(tempo): add ExplainResponse types and explainQuery datasource method"
```

---

### Task 6: Create the ExplainPanel component

**Files:**
- Create: `public/app/plugins/datasource/tempo/traceql/ExplainPanel.tsx`

**Step 1: Create the component**

```tsx
import { css } from '@emotion/css';
import { useState } from 'react';

import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';

import { ExplainNode } from '../types';

interface Props {
  node: ExplainNode;
  depth?: number;
}

function ExplainTreeNode({ node, depth = 0 }: Props) {
  const styles = useStyles2(getStyles);
  const [collapsed, setCollapsed] = useState(false);
  const hasChildren = node.children && node.children.length > 0;

  return (
    <div className={styles.node} style={{ paddingLeft: depth * 16 }}>
      <div className={styles.nodeHeader} onClick={() => hasChildren && setCollapsed(!collapsed)}>
        {hasChildren && (
          <span className={styles.toggle}>{collapsed ? '▶' : '▼'}</span>
        )}
        <span className={styles.nodeName}>{node.name}</span>
        {node.detail !== node.name && (
          <span className={styles.nodeDetail}>{node.detail}</span>
        )}
      </div>
      {!collapsed && hasChildren && node.children!.map((child, i) => (
        <ExplainTreeNode key={i} node={child} depth={depth + 1} />
      ))}
    </div>
  );
}

interface ExplainPanelProps {
  root: ExplainNode;
}

export function ExplainPanel({ root }: ExplainPanelProps) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.container}>
      <div className={styles.title}>Logical Query Plan</div>
      <ExplainTreeNode node={root} />
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    backgroundColor: theme.colors.background.secondary,
    borderRadius: theme.shape.radius.default,
    padding: theme.spacing(1, 2),
    marginTop: theme.spacing(1),
    fontFamily: theme.typography.fontFamilyMonospace,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  title: css({
    fontFamily: theme.typography.fontFamily,
    fontSize: theme.typography.bodySmall.fontSize,
    fontWeight: theme.typography.fontWeightBold,
    color: theme.colors.text.secondary,
    marginBottom: theme.spacing(0.5),
  }),
  node: css({
    lineHeight: '1.6',
  }),
  nodeHeader: css({
    display: 'flex',
    alignItems: 'baseline',
    gap: theme.spacing(0.5),
    cursor: 'pointer',
    '&:hover': {
      color: theme.colors.text.primary,
    },
  }),
  toggle: css({
    fontSize: '10px',
    color: theme.colors.text.secondary,
    width: '12px',
    flexShrink: 0,
  }),
  nodeName: css({
    fontWeight: theme.typography.fontWeightBold,
    color: theme.colors.text.primary,
  }),
  nodeDetail: css({
    color: theme.colors.text.secondary,
    marginLeft: theme.spacing(0.5),
  }),
});
```

**Step 2: Verify TypeScript compiles**

```bash
cd /Users/xiaoguang/work/repo/grafana/grafana
yarn tsc --noEmit -p public/app/plugins/datasource/tempo/tsconfig.json 2>/dev/null || npx tsc --noEmit --project public/app/plugins/datasource/tempo 2>&1 | head -20
```

Expected: no errors (or only pre-existing errors).

**Step 3: Commit**

```bash
git add public/app/plugins/datasource/tempo/traceql/ExplainPanel.tsx
git commit -m "feat(tempo): add ExplainPanel component for rendering TraceQL logical plan tree"
```

---

### Task 7: Add explain toggle to the TraceQL QueryEditor

**Files:**
- Modify: `public/app/plugins/datasource/tempo/traceql/QueryEditor.tsx`

**Step 1: Add state, toggle, and ExplainPanel to QueryEditor**

The component currently starts with `export function QueryEditor(props: Props) {`. Add the following changes:

At the top of the file, add imports:
```typescript
import { SyntheticEvent, useState } from 'react';
import { QueryHeaderSwitch } from '@grafana/plugin-ui';
import { ExplainPanel } from './ExplainPanel';
import { ExplainNode } from '../types';
```

Inside `QueryEditor`, after `const query = defaults(props.query, defaultQuery);`, add:

```typescript
const EXPLAIN_KEY = 'TempoQueryEditorExplainDefault';
const [explain, setExplain] = useState(window.localStorage.getItem(EXPLAIN_KEY) === 'true');
const [explainPlan, setExplainPlan] = useState<ExplainNode | null>(null);
const [explainError, setExplainError] = useState<string | null>(null);

const onExplainChange = (e: SyntheticEvent<HTMLInputElement>) => {
  const checked = e.currentTarget.checked;
  window.localStorage.setItem(EXPLAIN_KEY, checked ? 'true' : 'false');
  setExplain(checked);
  if (!checked) {
    setExplainPlan(null);
    setExplainError(null);
  }
};

const fetchExplainPlan = async (q: string) => {
  if (!q) {
    return;
  }
  try {
    const resp = await props.datasource.explainQuery(q, props.range);
    setExplainPlan(resp.plan ?? null);
    setExplainError(null);
  } catch (err) {
    setExplainError(err instanceof Error ? err.message : 'Failed to fetch explain plan');
    setExplainPlan(null);
  }
};

// Fetch plan when explain is toggled on with a non-empty query
useEffect(() => {
  if (explain && query.query) {
    fetchExplainPlan(query.query);
  }
}, [explain, query.query]); // eslint-disable-line react-hooks/exhaustive-deps
```

Add `useEffect` to the React import: `import { SyntheticEvent, useEffect, useState } from 'react';`

In the JSX, add the `QueryHeaderSwitch` toggle just before `<TraceQLEditor ...>`:

```tsx
<QueryHeaderSwitch label="Explain query" value={explain} onChange={onExplainChange} />
<TraceQLEditor ... />
```

After `</div>` that wraps `<TempoQueryBuilderOptions ...>`, add:

```tsx
{explain && explainError && (
  <Alert title="Failed to load explain plan" severity="warning">
    {explainError}
  </Alert>
)}
{explain && explainPlan && <ExplainPanel root={explainPlan} />}
```

Add `Alert` to `@grafana/ui` imports.

**Step 2: Run the existing QueryEditor tests to make sure nothing broke**

```bash
cd /Users/xiaoguang/work/repo/grafana/grafana
yarn jest public/app/plugins/datasource/tempo/traceql/ --no-coverage
```

Expected: existing tests PASS (there are no QueryEditor-specific tests currently, so this may just be a compile check).

**Step 3: Commit**

```bash
git add public/app/plugins/datasource/tempo/traceql/QueryEditor.tsx
git commit -m "feat(tempo): add Explain query toggle to TraceQL QueryEditor"
```

---

### Task 8: Add explain toggle to TraceQLSearch (Search tab)

**Files:**
- Modify: `public/app/plugins/datasource/tempo/SearchTraceQLEditor/TraceQLSearch.tsx`

**Step 1: Add state and toggle logic**

At the top of the file, extend existing React import to include `useEffect, useState, SyntheticEvent`.

Add imports:
```typescript
import { QueryHeaderSwitch } from '@grafana/plugin-ui';
import { ExplainPanel } from '../traceql/ExplainPanel';
import { ExplainNode } from '../types';
```

Inside `TraceQLSearch`, after the existing `const [traceQlQuery, setTraceQlQuery] = useState<string>('');`, add:

```typescript
const EXPLAIN_KEY = 'TempoQueryEditorExplainDefault';
const [explain, setExplain] = useState(window.localStorage.getItem(EXPLAIN_KEY) === 'true');
const [explainPlan, setExplainPlan] = useState<ExplainNode | null>(null);
const [explainError, setExplainError] = useState<string | null>(null);

const onExplainChange = (e: SyntheticEvent<HTMLInputElement>) => {
  const checked = e.currentTarget.checked;
  window.localStorage.setItem(EXPLAIN_KEY, checked ? 'true' : 'false');
  setExplain(checked);
  if (!checked) {
    setExplainPlan(null);
    setExplainError(null);
  }
};

useEffect(() => {
  if (!explain || !traceQlQuery) {
    return;
  }
  datasource.explainQuery(traceQlQuery, range).then((resp) => {
    setExplainPlan(resp.plan ?? null);
    setExplainError(null);
  }).catch((err) => {
    setExplainError(err instanceof Error ? err.message : 'Failed to fetch explain plan');
    setExplainPlan(null);
  });
}, [explain, traceQlQuery]); // eslint-disable-line react-hooks/exhaustive-deps
```

In the JSX, add `QueryHeaderSwitch` in the `rawQueryContainer` div, next to the "Edit in TraceQL" button:

```tsx
<div className={styles.rawQueryContainer}>
  <RawQuery query={templateSrv.replace(traceQlQuery)} lang={{ grammar: traceqlGrammar, name: 'traceql' }} />
  <Stack gap={1} alignItems="center">
    <QueryHeaderSwitch label="Explain query" value={explain} onChange={onExplainChange} />
    <Button variant="secondary" size="sm" onClick={...}>Edit in TraceQL</Button>
  </Stack>
</div>
```

After `<TempoQueryBuilderOptions ... />`, add:

```tsx
{explain && explainError && (
  <Alert title="Failed to load explain plan" severity="warning">
    {explainError}
  </Alert>
)}
{explain && explainPlan && <ExplainPanel root={explainPlan} />}
```

Add `Alert` to `@grafana/ui` imports.

**Step 2: Run TraceQLSearch tests**

```bash
cd /Users/xiaoguang/work/repo/grafana/grafana
yarn jest public/app/plugins/datasource/tempo/SearchTraceQLEditor/ --no-coverage
```

Expected: existing tests PASS.

**Step 3: Commit**

```bash
git add public/app/plugins/datasource/tempo/SearchTraceQLEditor/TraceQLSearch.tsx
git commit -m "feat(tempo): add Explain query toggle to TraceQLSearch (Search tab)"
```

---

## Verification

### Manual smoke test

1. Start a local Grafana + Tempo stack
2. Open Explore → Tempo datasource
3. **TraceQL tab**: type `{status=error}`, toggle "Explain query" — verify plan tree appears
4. **TraceQL tab**: type `{status=error} | rate()`, toggle "Explain query" — verify `RateNode` is root
5. **Search tab**: add a filter (e.g., status=error), toggle "Explain query" — verify plan tree appears
6. **Empty query**: toggle explain with empty query — verify no crash, no plan shown
7. **Tempo unavailable**: toggle explain — verify error `Alert` appears

### Run all Tempo frontend tests

```bash
cd /Users/xiaoguang/work/repo/grafana/grafana
yarn jest public/app/plugins/datasource/tempo/ --no-coverage
```

Expected: all tests PASS.

### Run all Tempo backend tests

```bash
cd ../tempo
go test ./pkg/api/... ./modules/frontend/... -v -run "TestExplain|TestParseExplain"
```

Expected: all new tests PASS.
