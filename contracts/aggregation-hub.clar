(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-DISTRICT u101)
(define-constant ERR-VOTING-CLOSED u102)
(define-constant ERR-ALREADY-AGGREGATED u103)
(define-constant ERR-ELECTION-NOT-FOUND u104)
(define-constant ERR-INVALID-CANDIDATE u105)
(define-constant ERR-NOT-FINALIZED u106)
(define-constant ERR-INVALID-TALLY u107)
(define-constant ERR-ELECTION-CLOSED u108)
(define-constant ERR-INVALID-TIMESTAMP u109)
(define-constant ERR-INVALID-ADMIN u110)

(define-data-var election-id uint u0)
(define-data-var admin-principal principal tx-sender)
(define-data-var is-election-active bool false)
(define-data-var aggregation-complete bool false)
(define-data-var total-districts uint u0)
(define-data-var districts-finalized uint u0)

(define-map district-tallies
  { election-id: uint, district-id: uint }
  { votes: (list 50 { candidate: (string-ascii 50), count: uint }), verified: bool }
)

(define-map election-results
  { election-id: uint }
  {
    total-votes: uint,
    candidate-counts: (list 50 { candidate: (string-ascii 50), count: uint }),
    winner: (string-ascii 50),
    certified: bool,
    timestamp: uint
  }
)

(define-map district-status
  { election-id: uint, district-id: uint }
  { submitted: bool, vote-count: uint, finalized: bool }
)

(define-read-only (get-election-results (id uint))
  (map-get? election-results { election-id: id })
)

(define-read-only (get-district-tally (election-id uint) (district-id uint))
  (map-get? district-tallies { election-id: election-id, district-id: district-id })
)

(define-read-only (get-district-status (election-id uint) (district-id uint))
  (map-get? district-status { election-id: election-id, district-id: district-id })
)

(define-read-only (get-election-status)
  (ok { active: (var-get is-election-active), finalized: (var-get aggregation-complete) })
)

(define-read-only (get-total-districts)
  (ok (var-get total-districts))
)

(define-private (validate-admin)
  (if (is-eq tx-sender (var-get admin-principal))
      (ok true)
      (err ERR-INVALID-ADMIN))
)

(define-private (validate-election-active)
  (if (var-get is-election-active)
      (ok true)
      (err ERR-ELECTION-CLOSED))
)

(define-private (validate-district (district-id uint))
  (if (< district-id (var-get total-districts))
      (ok true)
      (err ERR-INVALID-DISTRICT))
)

(define-private (validate-tally (tally (list 50 { candidate: (string-ascii 50), count: uint })))
  (if (> (len tally) u0)
      (ok true)
      (err ERR-INVALID-TALLY))
)

(define-private (validate-timestamp (ts uint))
  (if (>= ts block-height)
      (ok true)
      (err ERR-INVALID-TIMESTAMP))
)

(define-public (initialize-election (district-count uint) (timestamp uint))
  (begin
    (try! (validate-admin))
    (asserts! (not (var-get is-election-active)) (err ERR-ELECTION-CLOSED))
    (try! (validate-timestamp timestamp))
    (var-set total-districts district-count)
    (var-set election-id (+ (var-get election-id) u1))
    (var-set is-election-active true)
    (var-set districts-finalized u0)
    (var-set aggregation-complete false)
    (map-set election-results { election-id: (var-get election-id) }
      {
        total-votes: u0,
        candidate-counts: (list ),
        winner: "",
        certified: false,
        timestamp: block-height
      }
    )
    (ok (var-get election-id))
  )
)

(define-public (aggregate-district-tally (district-id uint) (tally (list 50 { candidate: (string-ascii 50), count: uint })))
  (let (
      (current-election (var-get election-id))
      (district-status-entry (default-to { submitted: false, vote-count: u0, finalized: false }
        (map-get? district-status { election-id: current-election, district-id: district-id })))
    )
    (try! (validate-election-active))
    (try! (validate-district district-id))
    (try! (validate-tally tally))
    (asserts! (not (get finalized district-status-entry)) (err ERR-ALREADY-AGGREGATED))
    (map-set district-tallies
      { election-id: current-election, district-id: district-id }
      { votes: tally, verified: true }
    )
    (map-set district-status
      { election-id: current-election, district-id: district-id }
      {
        submitted: true,
        vote-count: (fold + (map get count tally) u0),
        finalized: true
      }
    )
    (var-set districts-finalized (+ (var-get districts-finalized) u1))
    (print { event: "district-aggregated", election-id: current-election, district-id: district-id })
    (ok true)
  )
)

(define-public (finalize-election (winner (string-ascii 50)))
  (let (
      (current-election (var-get election-id))
      (current-results (unwrap! (map-get? election-results { election-id: current-election }) (err ERR-ELECTION-NOT-FOUND)))
      (total-votes (fold + (map get vote-count (map-get? district-status { election-id: current-election }) u0)))
    )
    (try! (validate-admin))
    (try! (validate-election-active))
    (asserts! (is-eq (var-get districts-finalized) (var-get total-districts)) (err ERR-NOT-FINALIZED))
    (map-set election-results { election-id: current-election }
      {
        total-votes: total-votes,
        candidate-counts: (merge-candidate-counts current-election),
        winner: winner,
        certified: true,
        timestamp: block-height
      }
    )
    (var-set is-election-active false)
    (var-set aggregation-complete true)
    (print { event: "election-finalized", election-id: current-election, winner: winner })
    (ok true)
  )
)

(define-private (merge-candidate-counts (election-id uint))
  (fold merge-tally
    (map get votes (map-get? district-tallies { election-id: election-id }))
    (list )
  )
)

(define-private (merge-tally (tally (list 50 { candidate: (string-ascii 50), count: uint }))
                             (acc (list 50 { candidate: (string-ascii 50), count: uint })))
  (fold merge-candidate tally acc)
)

(define-private (merge-candidate (entry { candidate: (string-ascii 50), count: uint })
                                (acc (list 50 { candidate: (string-ascii 50), count: uint })))
  (let (
      (candidate (get candidate entry))
      (count (get count entry))
      (existing (filter (lambda (x) (is-eq (get candidate x) candidate)) acc))
    )
    (if (is-eq (len existing) u0)
        (append acc { candidate: candidate, count: count })
        (map-set-candidate-count acc candidate (+ (get count (unwrap-panic (element-at existing u0))) count))
    )
  )
)

(define-private (map-set-candidate-count
    (counts (list 50 { candidate: (string-ascii 50), count: uint }))
    (candidate (string-ascii 50))
    (new-count uint))
  (map (lambda (entry)
         (if (is-eq (get candidate entry) candidate)
             { candidate: candidate, count: new-count }
             entry))
       counts)
)