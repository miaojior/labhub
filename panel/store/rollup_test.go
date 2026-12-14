package store

import (
	"reflect"
	"testing"
	"time"
)

func TestSplitRangeUsesHourlyAndOnlyEdges(t *testing.T) {
	start := time.Date(2026, 12, 2, 10, 19, 0, 0, time.FixedZone("CST", 8*3600))
	end := start.Add(2*time.Hour + 14*time.Minute)
	got := splitRange(start, end, start.Location(), false)
	want := []sourceRange{
		{Start: start, End: start.Add(41 * time.Minute)},
		{Start: start.Add(41 * time.Minute), End: start.Add(101 * time.Minute), Hourly: true},
		{Start: start.Add(101 * time.Minute), End: end},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ranges = %+v, want %+v", got, want)
	}
}

func TestSplitRangeInsideHourReadsRawOnce(t *testing.T) {
	start := time.Date(2026, 12, 2, 10, 19, 0, 0, time.UTC)
	end := start.Add(20 * time.Minute)
	if got := splitRange(start, end, time.UTC, false); !reflect.DeepEqual(got, []sourceRange{{Start: start, End: end}}) {
		t.Fatalf("ranges = %+v", got)
	}
}
