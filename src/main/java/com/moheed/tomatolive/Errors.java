package com.moheed.tomatolive;

import java.util.Map;
import org.springframework.http.*;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;
import org.springframework.web.context.request.WebRequest;

@RestControllerAdvice
class Errors extends ResponseEntityExceptionHandler {
    record Problem(String code, String message) {}

    static Map<String, Problem> body(String code, String message) {
        return Map.of("error", new Problem(code, message));
    }

    @ExceptionHandler(Failure.class)
    ResponseEntity<?> failure(Failure e) {
        return ResponseEntity.status(e.status).body(body(e.code, e.getMessage()));
    }

    @Override
    protected ResponseEntity<Object> handleExceptionInternal(Exception ex, Object value, HttpHeaders headers,
                                                               HttpStatusCode status, WebRequest request) {
        String message = HttpStatus.valueOf(status.value()).getReasonPhrase();
        if (ex instanceof MethodArgumentNotValidException invalid && invalid.getFieldError() != null) {
            var field = invalid.getFieldError();
            message = field.getField() + " " + field.getDefaultMessage();
        }
        return new ResponseEntity<>(body("HTTP_" + status.value(), message), headers, status);
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<?> unexpected(Exception e) {
        logger.error("Request failed", e);
        return ResponseEntity.internalServerError().body(body("INTERNAL", "Unexpected server error"));
    }
}

class Failure extends RuntimeException {
    final int status;
    final String code;

    Failure(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    static Failure conflict(String message) {
        return new Failure(409, "CONFLICT", message);
    }

    static Failure missing(String entity) {
        return new Failure(404, "NOT_FOUND", entity + " not found");
    }

    static Failure forbidden() {
        return new Failure(403, "FORBIDDEN", "Access denied");
    }
}
