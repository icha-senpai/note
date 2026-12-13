package cloud

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	as3 "github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

var (
	ErrCloudObjectChanged               = errors.New("cloud object changed")
	ErrCloudConditionalWriteUnsupported = errors.New("cloud conditional write unsupported")
)

func (s3 *S3) UploadBytesIfUnchanged(filePath string, data []byte, etag string, exists bool) (int64, error) {
	if exists && etag == "" {
		return 0, ErrCloudConditionalWriteUnsupported
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(s3.S3.Timeout)*time.Second)
	defer cancel()
	input := &as3.PutObjectInput{
		Bucket: aws.String(s3.Conf.S3.Bucket), Key: aws.String(path.Join("repo", filePath)),
		CacheControl: aws.String("no-cache"), Body: bytes.NewReader(data),
	}
	if exists {
		input.IfMatch = aws.String(etag)
	} else {
		input.IfNoneMatch = aws.String("*")
	}
	service := s3.getService()
	_, err := service.PutObject(ctx, input)
	if err == nil {
		return int64(len(data)), nil
	}
	var responseErr *smithyhttp.ResponseError
	if errors.As(err, &responseErr) {
		switch responseErr.HTTPStatusCode() {
		case http.StatusPreconditionFailed:
			if retryETag := spacesWriteETag(s3.Conf.S3.Endpoint, etag); exists && retryETag != "" {
				input.IfMatch = aws.String(retryETag)
				input.Body = bytes.NewReader(data)
				_, err = service.PutObject(ctx, input)
				if err == nil {
					return int64(len(data)), nil
				}
				if !errors.As(err, &responseErr) {
					return 0, err
				}
				switch responseErr.HTTPStatusCode() {
				case http.StatusPreconditionFailed, http.StatusConflict:
					return 0, ErrCloudObjectChanged
				case http.StatusNotFound:
					if s3.isErrNotFound(err) {
						return 0, ErrCloudObjectChanged
					}
				}
				return 0, err
			}
			return 0, ErrCloudObjectChanged
		case http.StatusConflict:
			return 0, ErrCloudObjectChanged
		case http.StatusNotFound:
			if exists && s3.isErrNotFound(err) {
				return 0, ErrCloudObjectChanged
			}
		case http.StatusNotImplemented:
			return 0, ErrCloudConditionalWriteUnsupported
		case http.StatusBadRequest:
			var apiErr smithy.APIError
			if errors.As(err, &apiErr) {
				switch apiErr.ErrorCode() {
				case "NotImplemented", "UnsupportedHeader":
					return 0, ErrCloudConditionalWriteUnsupported
				case "InvalidArgument", "InvalidRequest":
					message := strings.ToLower(apiErr.ErrorMessage())
					if (strings.Contains(message, "if-match") || strings.Contains(message, "if-none-match")) &&
						(strings.Contains(message, "not supported") || strings.Contains(message, "not implemented") || strings.Contains(message, "unsupported")) {
						return 0, ErrCloudConditionalWriteUnsupported
					}
				}
			}
		}
	}
	return 0, err
}

func spacesWriteETag(endpoint, etag string) string {
	if len(etag) < 3 || etag[0] != '"' || etag[len(etag)-1] != '"' {
		return ""
	}
	unquoted := etag[1 : len(etag)-1]
	if strings.ContainsAny(unquoted, "*,\" \t") {
		return ""
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Scheme != "https" || !strings.HasSuffix(strings.ToLower(parsed.Hostname()), ".digitaloceanspaces.com") {
		return ""
	}
	return unquoted
}
