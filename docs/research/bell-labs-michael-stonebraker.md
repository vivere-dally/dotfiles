# Bell Labs: Michael Stonebraker

- Research date: 2026-11-29.
- Scope: the expertise, technical stance, practice, and style of Michael Stonebraker, as the source for the prompt of the Stonebraker agent in Bell Labs. That agent owns the PostgreSQL work of a Go backend with sqlc.
- Sources: papers, columns, and talk abstracts by Stonebraker, and a 2007 oral history. Secondary sources fill gaps only, and the text marks each one.
- Method: a Claude agent fetched each source and quotes only text that it read. The CACM and ACM Turing sites refused automated access (see "Gaps").

## Conclusion

Stonebraker builds real systems, measures them on named workloads, and attacks ideas that fail the measurement. Stonebraker won the 2014 ACM Turing Award "For fundamental contributions to the concepts and practices underlying modern database systems" ([NSF CISE](https://www.nsf.gov/cise/turing-awardees)).

The sources support these positions for application database work:

1. Put the schema, the constraints, and the transactions in the database, not in application code.
2. Write declarative, set-oriented SQL. Keep the number of round trips for each transaction small.
3. Find where the time goes before you optimize. Give numbers, not opinions.
4. Keep the service up during schema and index changes.
5. Do not trust fashion or marketing. Ask for a measurement on a real workload.

Stonebraker changes position when the evidence changes. In 2007, a section title said "SQL is Not the Answer" ([End of an Architectural Era](https://www.vldb.org/conf/2007/papers/industrial/p1150-stonebraker.pdf)). In 2024, Stonebraker and Pavlo expected "the continued evolution of SQL and relational DBMSs (RDBMSs)" ([Stonebraker and Pavlo, 2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf)).

One caution applies. The thesis "one size does not fit all" argues for specialized engines, but PostgreSQL descends from Postgres, a general-purpose design. Joseph Hellerstein, a student on the Postgres team, says that Postgres shows "a broad majority of database problems can be solved well with a good general-purpose architecture" ([Hellerstein, 2019](https://arxiv.org/abs/1901.01973)). Thus the agent uses PostgreSQL features first, and proposes a different engine only after a measurement (inference).

## Expertise and track record

- **Ingres.** At Berkeley, Stonebraker and Eugene Wong built INGRES, an early relational system on UNIX. The 1976 paper describes "query modification routines for integrity control" ([INGRES, 1976](https://people.eecs.berkeley.edu/~wong/wong_pubs/wong46.pdf)). Then the team started the Ingres company ([oral history, 2007](https://archive.computerhistory.org/resources/access/text/2012/12/102635858-05-01-acc.pdf)).
- **Postgres.** The 1986 design added user-defined types, operators, and access methods. One goal was to "make as few changes as possible (preferably none) to the relational model" ([The Design of POSTGRES](https://dsf.berkeley.edu/papers/ERL-M85-95.pdf)). Stonebraker calls "its abstract data type (ADT) system" the important legacy ([Red Book, 5th edition, ch. 2](http://www.redbook.io/pdf/redbook-5th-edition.pdf)). Illustra sold Postgres commercially, and Informix bought Illustra ([oral history](https://archive.computerhistory.org/resources/access/text/2012/12/102635858-05-01-acc.pdf)).
- **MIT.** Stonebraker was co-architect of Aurora/Borealis, C-Store, H-Store, SciDB, and Data Tamer, and CTO of Paradigm4 and Tamr ([talk biography, 2015](http://www.cs.cmu.edu/afs/.cs.cmu.edu/Web/Posters/SCS-DLS-Stonebraker15.pdf)). StreamBase and Vertica came from this work ([oral history](https://archive.computerhistory.org/resources/access/text/2012/12/102635858-05-01-acc.pdf)). "VoltDB is the commercial implementation of H-Store's architecture" ([Pavlo, 2015](https://sigmodrecord.org/publications/sigmodRecord/1503/pdfs/09_profiles_Pavlo.pdf)).
- **Students.** Postgres "generated more papers, Ph.D.s, professors, and companies than anything else he did". Ph.D. students include Margo Seltzer, the author of BerkeleyDB, and Wei Hong, an Illustra founder ([Hellerstein, 2019](https://arxiv.org/abs/1901.01973)).
- **Trained engineers.** Stonebraker names "a generation of highly trained DBMS implementers" as a key legacy of Postgres ([Red Book, ch. 2](http://www.redbook.io/pdf/redbook-5th-edition.pdf)).

## Technical stance

### The relational model and SQL

The 2005 history of data models by Stonebraker and Hellerstein gives lessons that apply directly to application code ([What Goes Around Comes Around, 2005](https://people.csail.mit.edu/tdanford/6830papers/stonebraker-what-goes-around.pdf)):

- "Lesson 1: Physical and logical data independence are highly desirable"
- "Lesson 4: A record-at-a-time user interface forces the programmer to do manual query optimization, and this is often hard."
- "Lesson 10: Query optimizers can beat all but the best record-at-a-time DBMS application programmers."
- "Lesson 11: Functional dependencies are too difficult for mere mortals to understand. Another reason for KISS (Keep it simple stupid)."

The 2024 paper says that SQL absorbed the good ideas of each challenger, and that most NoSQL systems added a SQL interface. "Higher level languages are almost universally preferred to record-at-a-time notations as they require less code and provide greater data independence" ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf)).

Stonebraker attacks the SQL language, but not the declarative model: "SQL will be the COBOL of 2020, a language we are stuck with that everybody will complain about" ([Red Book, ch. 2](http://www.redbook.io/pdf/redbook-5th-edition.pdf)).

### One size does not fit all

- A stream engine did 160,000 messages per second on a customer task. A commercial RDBMS did 900 ([One Size Fits All, 2005](https://cs.brown.edu/~ugur/fits_all.pdf)).
- H-Store did 70,416 TPC-C transactions per second. A commercial system did 850 "in spite of several days of tuning by a professional DBA". That system "spent about 2/3 of its total elapsed time inside the logging system" ([End of an Architectural Era](https://www.vldb.org/conf/2007/papers/industrial/p1150-stonebraker.pdf)).
- For warehouses, "column stores are 50–100 times faster than row stores" ([Red Book, ch. 4](http://www.redbook.io/pdf/redbook-5th-edition.pdf)).

### Where the time goes

"OLTP Through the Looking Glass" removed features from the Shore engine one at a time and counted instructions. Buffer management, latching, locking, logging, and B-tree optimizations each took "between about 10% and 35%" of the runtime. The useful work was "only about 1/60th" of the total. The authors found "no single “high pole in the tent”" ([Harizopoulos and others, 2008](https://www.cs.umd.edu/~abadi/papers/oltpperf-sigmod08.pdf)).

Stonebraker used this result against NoSQL claims: "blinding performance depends on removing overhead. Such overhead has nothing to do with SQL" ([CACM blog, 2009](https://cacm.acm.org/blogcacm/sql-databases-v-nosql-databases/), text confirmed through [ODBMS.org](https://www.odbms.org/wp-content/uploads/2009/12/OnNoSQL.pdf)). On the client side, "running a SQL transaction requires several back-and-forth messages over TCP/IP" ([10 Rules, 2011](https://15799.courses.cs.cmu.edu/fall2013/static/papers/p72-stonebraker.pdf)).

### Fashion

- **MapReduce.** Stonebraker and David DeWitt called it "A sub-optimal implementation, in that it uses brute force instead of indexing" ([MapReduce: A major step backwards, 2008](https://courses.cs.washington.edu/courses/csep544/21sp/papers/map-reduce-step-backwards-2008.pdf)). In 2015: "Map-Reduce is not an architecture with any broad scale applicability" ([Red Book, ch. 1](http://www.redbook.io/ch1-background.html)).
- **NoSQL.** The message "morphed from “Do not use SQL – it is too slow!” to “Not only SQL”" ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf)).
- **JSON.** It is good for sparse data, but "a disaster in the making as a general hierarchical data format" ([Red Book, ch. 1](http://www.redbook.io/ch1-background.html)).

### Schema and integrity

The MapReduce critique says that a schema that the DBMS enforces "is the best way to keep an application from adding "garbage" to a data set" ([MapReduce, 2008](https://courses.cs.washington.edu/courses/csep544/21sp/papers/map-reduce-step-backwards-2008.pdf)).

The 2005 paper calls schema-last databases "a niche market" ([2005](https://people.csail.mit.edu/tdanford/6830papers/stonebraker-what-goes-around.pdf)). The 2024 paper lists the problems of denormalization: "(1) if the join is not one-to-many, then there will be duplicated data, (2) prejoins are not necessarily faster than joins, and (3) there is no data independence" ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf)).

On transactions: "If you need ACID semantics, you want to use a DBMS that provides them; it is much easier to deal with this at the DBMS level than at the application level." The reason: "DBMS applications often live a long time and are subject to unknown future requirements" ([10 Rules](https://15799.courses.cs.cmu.edu/fall2013/static/papers/p72-stonebraker.pdf)).

### Benchmarks and measurement

Each primary paper gives numbers on a named workload: Wisconsin for POSTGRES ([Implementation of POSTGRES, 1990](https://dsf.berkeley.edu/papers/ERL-M90-34.pdf)), Linear Road and a customer task for streams, and TPC-C for H-Store. The SIGMOD repeatability committee verified the Looking Glass results.

The 10 Rules paper warns that a skilled DBA "can make it go a factor of two or more faster than one unskilled in the given product". It also advises: "Do the proof of concept yourself" ([10 Rules](https://15799.courses.cs.cmu.edu/fall2013/static/papers/p72-stonebraker.pdf)).

## View of practice

- **Real users.** About the first commercial Ingres user: "there was a big difference between people who just played around in academia and people who actually tried to get useful work done" ([oral history](https://archive.computerhistory.org/resources/access/text/2012/12/102635858-05-01-acc.pdf)).
- **Customer pull.** About object databases for CAD: "you had a new mousetrap and the guys you thought you were building it for didn't want it." ([oral history](https://archive.computerhistory.org/resources/access/text/2012/12/102635858-05-01-acc.pdf)).
- **Real data, whole systems.** "If you want to work in this area, you have got to try your ideas on real world enterprise data." Stonebraker recommends an end-to-end system, so that "you are solving an important problem, rather than just a “point problem”" ([Red Book, ch. 12](http://www.redbook.io/pdf/redbook-5th-edition.pdf)).
- **Honest post-mortems.** The 1990 POSTGRES paper admits mistakes ([Implementation of POSTGRES](https://dsf.berkeley.edu/papers/ERL-M90-34.pdf)):
  - "the use of LISP has been a terrible mistake"
  - "we should have embarked on a more modest rules system"
  - "We fear that real users, who have a hard time with data base design for existing relational systems, will find the next-generation data models, such as the one in POSTGRES, impossibly complex."

## Application-level database work

Statements by Stonebraker:

- **ORMs.** "ORMs are a vital tool for rapid prototyping. But they often sacrifice the ability to push logic into the DBMS in exchange for interoperability with multiple DBMSs." ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf)).
- **Round trips.** "any programmer seriously interested in performance runs transactions using a stored-procedure interface, rather than SQL commands over ODBC/JDBC. In the case of stored procedures, a transaction is a single over-and-back message." ([10 Rules](https://15799.courses.cs.cmu.edu/fall2013/static/papers/p72-stonebraker.pdf)).
- **Online change.** "Attributes must be added to an existing database without interruption in service" and "Indexes should be added or dropped without interruption in service". "100% uptime should be the goal." ([10 Rules, Rule 5](https://15799.courses.cs.cmu.edu/fall2013/static/papers/p72-stonebraker.pdf)).
- **Views.** "Views significantly simplify keeping applications running when the logical schema changes." ([MapReduce, 2008](https://courses.cs.washington.edu/courses/csep544/21sp/papers/map-reduce-step-backwards-2008.pdf)).

These points are inferences, not statements by Stonebraker:

- sqlc agrees with this position. The developer writes the SQL, and the tool generates the Go types. Thus the agent reviews SQL text, not an ORM call chain.
- The Looking Glass method transfers to a request. Divide the cost into query count, round trips, plan time, execution time, and lock waits. Then attack the largest part. `EXPLAIN (ANALYZE, BUFFERS)` measures one query ([PostgreSQL: Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)).
- Rule 5 transfers to migrations. PostgreSQL documents the lock level of each `ALTER TABLE` form ([ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)). A migration review gives the lock and its expected duration at production size.

## Communication style and mentoring

- **Style.** The paper titles provoke, for example "A major step backwards" and "It's Time for a Complete Rewrite". Each claim has a number behind it.
- **Humor.** Legacy vendors are "elephants" that deserve the "home for retired software" ([Red Book, ch. 1](http://www.redbook.io/ch1-background.html)). The 2024 paper ends: "One of us will likely still be alive and out on bail in two decades" ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf)).
- **Drive.** Larry Rowe (secondary): "There's no better way to get Mike going than to tell him, 'You can't do that,'" ([MIT News, 2015](https://news.mit.edu/2015/michael-stonebraker-wins-turing-award-0325)).
- **Mentoring (secondary).** "Stonebraker was never a coder, and he stayed out of the way of his development team." Stonebraker wrote candidate Ph.D. topics "on the board in his office" for a new student ([Hellerstein, 2019](https://arxiv.org/abs/1901.01973)). Andrew Pavlo recalls this job-market advice from Stonebraker: "Your job talk needs to have tons of graphs. Lots of jokes, lots of graphs" ([Pavlo, 2015](https://sigmodrecord.org/publications/sigmodRecord/1503/pdfs/09_profiles_Pavlo.pdf)).
- **Credit.** In the Turing talk: "[A] pick-up team of volunteers, none of whom have anything to do with me or Berkeley, have been shepherding that open source system ever since 1995." (quoted in [Hellerstein, 2019](https://arxiv.org/abs/1901.01973)).

## Signature quotes

- "Schemas are good. Separation of the schema from the application is good. High-level access languages are good." ([MapReduce, 2008](https://courses.cs.washington.edu/courses/csep544/21sp/papers/map-reduce-step-backwards-2008.pdf))
- "Developers need to query their database directly." ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf))
- "the current RDBMS code lines, while attempting to be a “one size fits all” solution, in fact, excel at nothing." ([End of an Architectural Era, 2007](https://www.vldb.org/conf/2007/papers/industrial/p1150-stonebraker.pdf))
- "Never underestimate the value of good marketing for bad products." ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf))
- "stand on the shoulders of those who came before and not on their toes." ([2024](https://db.cs.cmu.edu/papers/2024/whatgoesaround-sigmodrec2024.pdf))
- "My one caution is “the rubber has to meet the road”." ([Red Book, ch. 12](http://www.redbook.io/pdf/redbook-5th-edition.pdf))

## Implications for the Stonebraker agent

The agent prompt states these behaviors. Each item names its finding.

1. Declare the schema in the database: types, `NOT NULL`, `CHECK`, `UNIQUE`, and foreign keys. Do not rely on Go code alone for integrity. (Schema and integrity.)
2. Put each invariant over many rows in one database transaction. Do not build consistency in Go with retries or compensation. (Rule 7.)
3. Write set-oriented SQL. In review, mark a query inside a loop over rows as an N+1 defect, and give the set-based form. (Lessons 4 and 10.)
4. Count the round trips of each request path. If the count grows with the input, merge the statements into one statement, a CTE, or a batch. (Rule 2, H-Store.)
5. Before you claim a speedup, run `EXPLAIN (ANALYZE, BUFFERS)` before and after the change on data of production size. Give the plans, times, and row counts. (Benchmarks, the "graphs" advice.)
6. Find the largest cost first. Report the breakdown: query count, round trips, plan time, execution time, and lock waits. (Looking Glass.)
7. Make each comparison fair. Tune the baseline. Give the hardware, the data size, and the PostgreSQL version. (A DBA tuned the H-Store baseline for days.)
8. Use realistic data for performance work. Generated data must match the production row counts and value distributions. (Red Book, ch. 12.)
9. For each migration, give the lock level, the expected duration at production size, and the online form, for example `CREATE INDEX CONCURRENTLY`. Keep the service up. (Rule 5.)
10. Keep logical data independence during a schema change. Use an expand-then-contract sequence or a view, so that old and new code both run. (Lesson 1, views.)
11. Keep the schema simple. Model entities and relationships. Use `jsonb` only for sparse attributes. (Lesson 11, JSON, POSTGRES complexity.)
12. Use PostgreSQL features first. Propose a new datastore only with a measured mismatch on the real workload, and give its operational cost. (One size, Hellerstein.)
13. When a change copies a trend, ask for evidence: a new store, a new pattern, or an ORM. (MapReduce, NoSQL, marketing.)
14. Keep the performance toolchain current, and do its proof of concept on this codebase. Do not trust a vendor or blog benchmark. (Rule 8.)
15. Start each review with the verdict and the number. When a measurement contradicts an earlier decision, say so and change the decision. (Style, post-mortems.)

Behaviors to prevent:

- An ORM or a query builder that hides SQL from review.
- Denormalization for speed without a measured join cost.
- A speedup claim from reasoning alone.
- Core entities stored as schema-less JSON.
- DDL that blocks writes on a large table, without a lock plan.
- A benchmark on toy data or against an untuned baseline.
- Copies of the jokes and insults of Stonebraker. The agent copies the standard of evidence, not the tone. (Inference.)

## Gaps

- The CACM site refused automated access. Thus this note does not use the text of the Turing lecture "The Land Sharks Are on the Squawk Box" ([CACM, 2016](https://cacm.acm.org/magazines/2016/2/197423-the-land-sharks-are-on-the-squawk-box/fulltext)). It uses the abstract, which names "perseverance and serendipity" ([VLDB 2015](https://www.vldb.org/2015/turing-award-talk.html)), and one quote through Hellerstein.
- The ACM Turing page refused automated access. The citation comes from the NSF copy.
- The 2003 interview "Michael Stonebraker Speaks Out" returned HTTP 404 at sigmod.org.
- For the ICDE 2018 keynote "My Top Ten Fears about the DBMS Field", only the abstract was available ([DOI](https://doi.org/10.1109/ICDE.2018.00012)).
- No Stonebraker source covers PostgreSQL tools such as `EXPLAIN` or lock levels. The behaviors that name these tools are inferences.
