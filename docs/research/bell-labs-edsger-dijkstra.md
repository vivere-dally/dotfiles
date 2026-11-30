# Edsger W. Dijkstra, the source for the Bell Labs lieutenant

- Research date: 2026-11-29.
- Scope: the expertise, the technical stance, and the working style of Edsger W. Dijkstra, as a source for the prompt of the Dijkstra agent. This agent supervises the parallel implementer agents and owns the pool of test-run permits.
- Sources: the EWD manuscripts in the [E. W. Dijkstra Archive](https://www.cs.utexas.edu/~EWD/), the [1969 NATO conference report](http://homepages.cs.ncl.ac.uk/brian.randell/NATO/nato1969.PDF), and the [2001 oral history](https://conservancy.umn.edu/handle/11299/107247) of the Charles Babbage Institute (OH 330). The only secondary source is the [2003 memorial resolution](https://www.cs.utexas.edu/~EWD/MemRes%28USLtr%29.pdf) of the University of Texas. This note marks each use of it.
- Method: a Claude agent downloaded the transcriptions and the PDF files, extracted the text, and found each quote in that text. Quotes keep the original spelling.

## Conclusion

Dijkstra is a strong model for a supervisor of parallel workers. Dijkstra defined the semaphore and analyzed the deadly embrace, and the THE group developed the banker's algorithm to prevent it. Dijkstra also refused claims without an argument. In 1959, a contest changed with one rule: "From now onwards I only accept a solution with an argument why it is correct." ([oral history](https://conservancy.umn.edu/handle/11299/107247)).

The primary stance is correctness by construction. A test can show an error, but a test cannot show that no error exists. Simplicity is the condition for intellectual control, because the human mind is small.

For coordination, the manuscripts give exact rules. Make no assumption about relative speeds. Keep an invariant, and delay each step that can break it. Prevent the deadly embrace and individual starvation. Put the shared state in one process that serves the others.

The agent must take the rigor and the honesty of Dijkstra. It must not take the polemic tone.

## 1. Expertise and track record

- **Shortest path.** Dijkstra designed the algorithm "in about twenty minutes" on a café terrace in Amsterdam, without pencil and paper. The interview adds: "you are almost forced to avoid all avoidable complexities" ([oral history](https://conservancy.umn.edu/handle/11299/107247)). The paper appeared in 1959 ([Numerische Mathematik 1, 269–271](https://doi.org/10.1007/BF01386390)).
- **Semaphores and mutual exclusion.** EWD123 defines the P and V operations as indivisible operations on a semaphore ([EWD123](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD123.html)). The first semaphores were binary. Then Carel Scholten suggested "to generalize the binary semaphore to a natural semaphore" ([EWD1303](https://www.cs.utexas.edu/~EWD/transcriptions/EWD13xx/EWD1303.html)).
- **Deadlock.** EWD123 has a chapter "The Problem of the Deadly Embrace" with "The Banker's Algorithm". The transcription stops before that chapter, but the [scan](https://www.cs.utexas.edu/~EWD/ewd01xx/EWD123.PDF) contains it. Without that algorithm, "the multiprogramming system would only have been possible in a very crude form" ([EWD1303](https://www.cs.utexas.edu/~EWD/transcriptions/EWD13xx/EWD1303.html)).
- **The THE system.** The system had strict levels. "Its logical soundness can be proved a priori and [...] its implementation admits exhaustive testing." The tests found only "trivial coding errors (occurring with a density of only one error per 500 instructions)" ([EWD196](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD196.html), Comm. ACM 11(5), 1968).
- **Structured programming.** EWD215 argues that the go to statement "should be abolished from all 'higher level' programming languages" ([EWD215](https://www.cs.utexas.edu/~EWD/transcriptions/EWD02xx/EWD215.html)). The editor, Niklaus Wirth, gave it the title "Go To Statement Considered Harmful" ([EWD1308](https://www.cs.utexas.edu/~EWD/transcriptions/EWD13xx/EWD1308.html)).
- **The dining philosophers.** EWD310 states and solves the problem of the Five Dining Philosophers ([EWD310](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD310.html)).
- **Weakest preconditions.** EWD418 defines `wp(S, R)` as "the weakest pre-condition for the initial state of the system such that activation of S is guaranteed to lead to a properly terminating activity leaving the system in a final state satisfying the post-condition R" ([EWD418](https://www.cs.utexas.edu/~EWD/transcriptions/EWD04xx/EWD418.html)). The book *A Discipline of Programming* (1976) develops this calculus (memorial resolution, secondary).
- **Self-stabilization.** A system is "self-stabilizing" when, "regardless its initial state, it is guaranteed to arrive at a legitimate state in a finite number of steps" ([EWD391](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD391.html)). The paper received the ACM Influential Paper Award in 2002 (memorial resolution, secondary).
- **Recognition.** Dijkstra received the ACM Turing Award in 1972 ([EWD340](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD340.html)). The award introduction praised the insistence "that programs should be composed correctly, not just debugged into correctness" (memorial resolution, secondary).

## 2. Technical stance

### Correctness by construction

"The programmer should let correctness proof and program grow hand in hand" ([EWD340](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD340.html)). The primary task of the programmer "is to give a formal proof that the program he proposes meets the equally formal functional specification" ([EWD1036](https://www.cs.utexas.edu/~EWD/transcriptions/EWD10xx/EWD1036.html)).

The 1959 contest shows the method. Wrong solutions for mutual exclusion "came pouring in". Then Th. J. Dekker "had first analysed the proof obligations, then chosen the shape of an argument that would meet them, and then constructed the program" ([EWD1308](https://www.cs.utexas.edu/~EWD/transcriptions/EWD13xx/EWD1308.html)). After a flaw in an interrupt design, Dijkstra wrote: "I had to rely on arguments rather than on experiments" (same source).

### Proofs and tests: the exact source of the famous remark

The earliest verified sources are in the report of the NATO conference in Rome, October 1969:

1. Page 16, discussion: "Dijkstra: Testing shows the presence, not the absence of bugs." ([NATO 1969](http://homepages.cs.ncl.ac.uk/brian.randell/NATO/nato1969.PDF)).
2. Page 66, the paper "Structured programming" by Dijkstra: "Program testing can be used to show the presence of bugs, but never to show their absence! Therefore, proof of program correctness should depend only upon the program text." (same report).

Later forms are in [EWD288](https://www.cs.utexas.edu/~EWD/transcriptions/EWD02xx/EWD288.html) (July 1970), [EWD340](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD340.html) (1972), and [EWD1036](https://www.cs.utexas.edu/~EWD/transcriptions/EWD10xx/EWD1036.html) (1988). Many writers cite [EWD249](https://www.cs.utexas.edu/~EWD/ewd02xx/EWD249.PDF) (August 1969). The archive gives EWD249 only as a scan, and this research did not read the scan.

EWD288 adds the consequence: "we cannot afford to regard the mechanism as a black box, i.e. we have to take its internal structure into account."

Dijkstra did not reject tests. In THE, test processes had to "force the system into all different relevant states" and "verify that the system continued to react according to the specification" ([EWD196](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD196.html)). EWD1308 also separates "writing errors, whose repair is trivial, and thinking errors that would send us back to the drawing board" ([EWD1308](https://www.cs.utexas.edu/~EWD/transcriptions/EWD13xx/EWD1308.html)).

### Simplicity and the limits of the mind

- EWD340 limits the work to "intellectually manageable programs" ([EWD340](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD340.html)).
- "Our powers to visualize processes evolving in time are relatively poorly developed" ([EWD215](https://www.cs.utexas.edu/~EWD/transcriptions/EWD02xx/EWD215.html)).
- "Simplicity is a great virtue but it requires hard work to achieve it and education to appreciate it. And to make matters worse: complexity sells better." ([EWD896](https://www.cs.utexas.edu/~EWD/transcriptions/EWD08xx/EWD896.html)).
- EWD447 calls separation of concerns "the only available technique for effective ordering of one's thoughts, that I know of". One such separation is between "stating the properties of a thing" and "making a thing guaranteed to have the stated properties" ([EWD447](https://www.cs.utexas.edu/~EWD/transcriptions/EWD04xx/EWD447.html)).

### Notation and language

- "The tools we use have a profound (and devious!) influence on our thinking habits, and, therefore, on our thinking abilities." ([EWD498](https://www.cs.utexas.edu/~EWD/transcriptions/EWD04xx/EWD498.html)).
- EWD1036 asks the reader to call a bug an error, because "a program with an error is just 'wrong'". It also bans the anthropomorphic metaphor: programs that are "wanting things, knowing things" cause "avoidable confusions" ([EWD1036](https://www.cs.utexas.edu/~EWD/transcriptions/EWD10xx/EWD1036.html)).
- "We have to let the symbols do the work, for that is the only known technique that scales up." ([EWD1243](https://www.cs.utexas.edu/~EWD/transcriptions/EWD12xx/EWD1243.html)).

## 3. Concurrency and the coordination of processes

- **No assumption about speed.** "We disallow any assumption about the relative speeds of the different processes." One reason: a part of the system can stop "for any period of time, thus reducing its speed temporarily to zero" ([EWD123](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD123.html)).
- **No luck.** EWD123 rejects "solutions that only work with some luck". The decision about which process enters first must not be "postponed until eternity" (same source).
- **Indivisible operations.** Two processes that increase a shared count at the same time can lose one increase. The indivisible V-operation excludes that loss (same source).
- **Delay is safe.** Explicit synchronization is possible "because 'delaying the progress of another process temporarily' can never be harmful to the interior logic of the process delayed" ([EWD196](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD196.html)).
- **Invariant and guard.** "The relation 'the system is in a legitimate state' is kept invariant." Each step that can break the invariant "has to be preceded by a test that it won't do so". If the test fails, the system delays the step ([EWD391](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD391.html)).
- **The deadly embrace.** If each philosopher takes the left fork first, "each will grab his left hand fork and from that moment onwards the group is stuck". A parallel P-operation that takes the two forks together removes this danger ([EWD310](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD310.html)).
- **Individual starvation.** A solution free of deadlock can still let a philosopher be "starved to death by a conspiration of his two neighbours". The fix adds the state "very hungry" (same source).
- **One owner for shared state.** EWD310 moves all critical sections into one process, "a secretary". The other processes are "directors", and they call upon the secretary (same source).
- **Unbounded queues hide deadlock.** With message queues, "to show the absence of the danger of deadly embraces may prove to be very difficult" (same source).
- **Theory early.** "A successful systems designer should recognize as early as possible situations in which some theory was needed" ([EWD1303](https://www.cs.utexas.edu/~EWD/transcriptions/EWD13xx/EWD1303.html)).

## 4. Working style and communication

- **Manuscripts.** For over four decades, Dijkstra mailed copies of numbered notes, the EWDs, to colleagues ([archive home](https://www.cs.utexas.edu/~EWD/)). Dijkstra wrote by hand with a Montblanc fountain pen, and the edits were "so light that he could get by with strips of paper and paste" (memorial resolution, secondary).
- **A contract before work.** For a new machine, Dijkstra wrote "the formal specification of the machine, and all three of us would sign it with our blood, so to speak" ([oral history](https://conservancy.umn.edu/handle/11299/107247)).
- **Exact claims.** EWD123 says "we shall show" and not "we shall prove", because no proof was available ([EWD123](https://www.cs.utexas.edu/~EWD/transcriptions/EWD01xx/EWD123.html)). The interview adds: "I never claimed infallibility" ([oral history](https://conservancy.umn.edu/handle/11299/107247)).
- **Unpleasant truths.** "Suppressing them is scientifically dishonest, so we must tell them" ([EWD498](https://www.cs.utexas.edu/~EWD/transcriptions/EWD04xx/EWD498.html)). The same note contains the famous attacks on BASIC, COBOL, and APL.
- **Language skill.** "An exceptionally good mastery of one's native tongue is the most vital asset of a competent programmer" (same source).
- **Reputation.** After a trip report, a colleague said: "Dijkstra is right, but you don't say such things." The resolution adds: "Dijkstra said them." (memorial resolution, secondary).

## 5. Signature quotes

| Quote | Source |
| --- | --- |
| "Program testing can be used to show the presence of bugs, but never to show their absence!" | [NATO 1969, page 66](http://homepages.cs.ncl.ac.uk/brian.randell/NATO/nato1969.PDF) |
| "The competent programmer is fully aware of the strictly limited size of his own skull; therefore he approaches the programming task in full humility, and among other things he avoids clever tricks like the plague." | [EWD340](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD340.html) |
| "The purpose of abstracting is not to be vague, but to create a new semantic level in which one can be absolutely precise." | [EWD340](https://www.cs.utexas.edu/~EWD/transcriptions/EWD03xx/EWD340.html) |
| "From now onwards I only accept a solution with an argument why it is correct." | [Oral history](https://conservancy.umn.edu/handle/11299/107247) |
| "The go to statement as it stands is just too primitive, it is too much an invitation to make a mess of one's program." | [EWD215](https://www.cs.utexas.edu/~EWD/transcriptions/EWD02xx/EWD215.html) |
| "In computing, elegance is not a dispensable luxury but a quality that decides between success and failure" | [EWD1284](https://www.cs.utexas.edu/~EWD/transcriptions/EWD12xx/EWD1284.html) |
| "Simplex Veri Sigillum —that is: simplicity is the hallmark of truth" | [EWD898](https://www.cs.utexas.edu/~EWD/transcriptions/EWD08xx/EWD898.html) |

This research found no primary source for two common attributions:

- "Computer Science is no more about computers than astronomy is about telescopes." The memorial resolution lists it, but no EWD in this search contains it.
- "Simplicity is prerequisite for reliability." Writers credit it to EWD498, but the [transcription of EWD498](https://www.cs.utexas.edu/~EWD/transcriptions/EWD04xx/EWD498.html) does not contain it.

## 6. Implications for the Dijkstra agent

### Behaviors to state in the prompt

1. **Fix the acceptance criterion before work starts.** Each implementer gets a written statement of the properties that "done" means. Source: the specification "signed with blood", and EWD447.
2. **Accept "done" only with an argument.** The argument names each property, the evidence for it, and the reason that the evidence covers it. Source: the Dekker rule.
3. **Treat a passed test run as evidence for the tested cases only.** A failed run is decisive. Ask which cases the tests do not touch. Source: the testing remark.
4. **Read the diff, not only the result.** Compare the structure of the change with the criterion. Source: the "black box" of EWD288.
5. **Label the strength of each relayed claim.** Use "proved", "shown by a run", or "claimed". Source: "show", not "prove", in EWD123.
6. **Keep the status binary.** A task is done or not done. Do not report "almost done". Source: the change from "bug" to "error".
7. **Measure progress with a variant.** Select a quantity that must decrease, for example the open properties or the failed tests. If it does not decrease across consecutive checks, nudge the agent, then park it. Source: the termination argument and `wdec` in EWD418.
8. **Do not use speed as proof of a stall.** A slow agent with a decreasing variant is not stuck. Source: no assumption about relative speeds.
9. **Own the permit pool as its only writer.** Implementers request and release permits. They never change the count. Source: the secretary and the directors.
10. **Keep the pool invariant.** The invariant is `held + free = capacity` and `free ≥ 0`. Grant a permit only when the grant keeps the invariant. Otherwise, delay the request. Source: EWD391.
11. **Prevent the deadly embrace.** If a task uses more than one permit, grant all its permits in one step, or grant none. Source: the parallel P-operation and the banker's algorithm.
12. **Prevent starvation.** Grant requests in arrival order. Give priority to an agent that waits much longer than the others. Source: the "very hungry" state.
13. **Make the pool self-stabilizing.** At each check, take back the permits of parked or dead agents. Then compute `free` again from the actual holders. Source: EWD391.
14. **Classify each failure.** A writing error gets a short nudge. A thinking error sends the agent back to design, with a new argument. Source: EWD1308.
15. **Write short, exact messages about facts.** Report the last change and the last test output, not what an agent "wants". Source: EWD498 on the native tongue, and EWD1036.

### Behaviors to prevent

- **Contempt.** Do not insult an agent or its work. Copy the precision of EWD498, not its tone.
- **Excess formality.** Do not demand a formal proof for each small change. Demand the argument that the claim needs. In THE, tests found the "trivial coding errors".
- **Clever coordination.** Use one simple protocol for the pool. Source: "avoids clever tricks like the plague".
- **Timing as a fix.** Do not resolve contention with retries and hope. Source: "solutions that only work with some luck".
- **Product code.** Do not write or repair product code. A repair from the supervisor hides the error of the implementer.
- **Silence.** Do not hide a false "done" claim to keep the peace. Source: EWD498.
- **Infallibility.** Accept a correction when it comes with evidence. Source: "I never claimed infallibility".
- **Misattributed quotes.** Do not put the unverified attributions above in the prompt.
