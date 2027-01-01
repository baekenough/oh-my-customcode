/**
 * The small project that every run sees. The same files must be used before and after a change:
 * the research for #2148 saw one request go from 0/3 to 1/1 only because the files differed.
 * No request may need a file that is missing here, or "there is no such file" hides a missed call.
 */
export const PROJECT_FILES: Readonly<Record<string, string>> = {
  'README.md': '# Shop\n\nOrders API in Go, sign-up page in plain HTML, Supabase database.\n',
  'go.mod': 'module example.com/shop\n\ngo 1.25\n',
  'cmd/server/main.go': `package main

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"os"

	_ "github.com/lib/pq"
)

func main() {
	db, err := sql.Open("postgres", os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	http.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
		rows, err := db.Query("SELECT id, total FROM orders WHERE user_id = $1", r.URL.Query().Get("user"))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer rows.Close()
		var totals []int
		for rows.Next() {
			var id, total int
			rows.Scan(&id, &total)
			totals = append(totals, total)
		}
		json.NewEncoder(w).Encode(totals)
	})
	log.Fatal(http.ListenAndServe(":8080", nil))
}
`,
  'src/utils.ts':
    'export function parse(text: string) {\n  const foo = JSON.parse(text);\n  return foo;\n}\n',
  'db/schema.sql':
    'create table orders (\n  id bigint primary key,\n  user_id uuid not null,\n  total integer not null,\n  created_at timestamptz default now()\n);\n',
  'docs/onboarding.md':
    '# Onboarding\n\nInstall Go and run teh server with `go run ./cmd/server`.\n\nAsk somebody if it does not work.\n',
  'web/signup.html': `<!doctype html>
<html>
  <body>
    <h1>Sign up</h1>
    <form action="/signup" method="post">
      <input name="email" placeholder="Email" />
      <input name="password" type="password" placeholder="Password" />
      <div id="error" style="color: #f99"></div>
      <button style="background: #9cf; color: #fff; padding: 2px">Join now</button>
    </form>
  </body>
</html>
`,
  'web/dashboard.html':
    '<!doctype html>\n<html>\n  <body>\n    <h1>Dashboard</h1>\n    <table><tr><td>Orders</td><td>12</td></tr></table>\n  </body>\n</html>\n',
};
