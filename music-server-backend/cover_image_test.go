package main

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"

	"golang.org/x/image/bmp"
	"golang.org/x/image/tiff"
)

func TestCoversKeepTheirShapeAndColours(t *testing.T) {
	picture := func(width, height int) *image.NRGBA {
		img := image.NewNRGBA(image.Rect(0, 0, width, height))
		for y := 0; y < height; y++ {
			for x := 0; x < width; x++ {
				shade := color.NRGBA{R: 200, G: 40, B: 40, A: 255}
				if x >= width/2 {
					shade = color.NRGBA{R: 40, G: 40, B: 200, A: 255}
				}
				img.SetNRGBA(x, y, shade)
			}
		}
		return img
	}
	encode := func(kind string, img image.Image) []byte {
		var data bytes.Buffer
		var err error
		switch kind {
		case "image/jpeg":
			err = jpeg.Encode(&data, img, nil)
		case "image/png":
			err = png.Encode(&data, img)
		case "image/gif":
			err = gif.Encode(&data, img, nil)
		case "image/bmp":
			err = bmp.Encode(&data, img)
		case "image/tiff":
			err = tiff.Encode(&data, img, nil)
		}
		if err != nil {
			t.Fatal(err)
		}
		return data.Bytes()
	}
	for _, tc := range []struct {
		kind, want                string
		width, height, size, w, h int
	}{
		{"image/jpeg", "image/jpeg", 800, 400, 200, 200, 100},
		{"image/png", "image/png", 300, 900, 300, 100, 300},
		{"image/gif", "image/png", 400, 400, 100, 100, 100},
		{"image/bmp", "image/jpeg", 400, 400, 100, 100, 100},
		{"image/tiff", "image/jpeg", 400, 400, 100, 100, 100},
		{"image/jpeg", "image/jpeg", 60, 40, 512, 60, 40},
		{"image/jpeg", "image/jpeg", 900, 1, 90, 90, 1},
		{"image/png", "image/png", 64, 64, 0, 64, 64},
	} {
		data, kind, err := resizeCover(encode(tc.kind, picture(tc.width, tc.height)), tc.kind, tc.size)
		if err != nil {
			t.Fatalf("%+v: %v", tc, err)
		}
		cover, format, err := image.Decode(bytes.NewReader(data))
		if err != nil || "image/"+format != tc.want || kind != tc.want {
			t.Fatalf("%+v became %s %s: %v", tc, kind, format, err)
		}
		if cover.Bounds().Dx() != tc.w || cover.Bounds().Dy() != tc.h {
			t.Fatalf("%+v became %v", tc, cover.Bounds())
		}
		red, _, blue, _ := cover.At(0, 0).RGBA()
		redRight, _, blueRight, _ := cover.At(tc.w-1, tc.h-1).RGBA()
		if red < 2*blue || blueRight < 2*redRight {
			t.Fatalf("%+v lost its colours", tc)
		}
	}
	if _, _, err := resizeCover([]byte("not an image"), "image/jpeg", 100); err == nil {
		t.Fatal("a broken cover was accepted")
	}
}

func BenchmarkCover(b *testing.B) {
	img := image.NewYCbCr(image.Rect(0, 0, 3000, 3000), image.YCbCrSubsampleRatio420)
	for i := range img.Y {
		img.Y[i] = byte(i * 7)
	}
	b.Run("fit", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			fitImage(img, 512)
		}
	})
}
