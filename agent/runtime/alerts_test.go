package runtime

import "testing"

func TestAlertBufferKeepsOccurrencesSeparateAndAcknowledgesByIdentity(t *testing.T) {
	var buffer alertBuffer
	buffer.add("disk", "inotify_watch_limit")
	first := buffer.snapshot(1024)
	if len(first) != 1 || first[0].GetOccurrenceId() == "" || first[0].GetOccurredAtNs() <= 0 {
		t.Fatalf("first alert snapshot = %+v", first)
	}
	buffer.add("disk", "inotify_watch_limit")
	second := buffer.snapshot(1024)
	if len(second) != 2 {
		t.Fatalf("repeated alert was merged: got %d events", len(second))
	}
	if second[0].GetOccurrenceId() == second[1].GetOccurrenceId() {
		t.Fatal("distinct alerts have the same occurrence identity")
	}
	if second[0].GetOccurredAtNs() <= 0 || second[1].GetOccurredAtNs() <= 0 {
		t.Fatalf("alert occurrence time missing: %+v", second)
	}
	remainingID := second[0].GetOccurrenceId()
	if remainingID == first[0].GetOccurrenceId() {
		remainingID = second[1].GetOccurrenceId()
	}

	buffer.acknowledge(first)
	remaining := buffer.snapshot(1024)
	if len(remaining) != 1 || remaining[0].GetOccurrenceId() != remainingID {
		t.Fatalf("acknowledging the first event changed the wrong pending event: %+v", remaining)
	}

}
