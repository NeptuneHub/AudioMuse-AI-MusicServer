package main

import (
	"bytes"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"

	_ "golang.org/x/image/bmp"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/tiff"
)

const coverQuality = 95

func fitImage(source image.Image, size int) image.Image {
	bounds := source.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	longest := max(width, height)
	if size > 0 && longest > size {
		width, height = max(1, (width*size+longest/2)/longest), max(1, (height*size+longest/2)/longest)
	}
	fitted := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.CatmullRom.Scale(fitted, fitted.Bounds(), source, bounds, draw.Src, nil)
	return fitted
}

func resizeCover(data []byte, contentType string, size int) ([]byte, string, error) {
	source, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, "", err
	}
	var resized bytes.Buffer
	if contentType == "image/png" || contentType == "image/gif" {
		err = png.Encode(&resized, fitImage(source, size))
		return resized.Bytes(), "image/png", err
	}
	err = jpeg.Encode(&resized, fitImage(source, size), &jpeg.Options{Quality: coverQuality})
	return resized.Bytes(), "image/jpeg", err
}
