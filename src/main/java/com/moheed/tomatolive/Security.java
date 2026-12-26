package com.moheed.tomatolive;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nimbusds.jose.jwk.source.ImmutableSecret;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.*;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
class Security {
    private final SecretKeySpec key;
    private final JwtEncoder encoder;

    Security(@Value("${app.jwt}") String secret) {
        byte[] bytes = secret.getBytes(StandardCharsets.UTF_8);
        if (bytes.length < 32) throw new IllegalArgumentException("JWT_SECRET requires at least 32 bytes");
        key = new SecretKeySpec(bytes, "HmacSHA256");
        encoder = new NimbusJwtEncoder(new ImmutableSecret<>(key));
    }

    String token(UUID id, String role) {
        var now = Instant.now();
        var claims = JwtClaimsSet.builder().issuer("tomato-live").subject(id.toString())
                .issuedAt(now).expiresAt(now.plusSeconds(86400)).claim("role", role).build();
        return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims))
                .getTokenValue();
    }

    static UUID require(Jwt jwt, String role) {
        if (!role.equals(jwt.getClaimAsString("role"))) throw Failure.forbidden();
        return UUID.fromString(jwt.getSubject());
    }

    static void rider(Jwt jwt, UUID id) {
        if (!require(jwt, "RIDER").equals(id)) throw Failure.forbidden();
    }

    @Bean
    SecurityFilterChain chain(HttpSecurity http, ObjectMapper mapper, @Value("${app.rate}") int rate) throws Exception {
        var decoder = NimbusJwtDecoder.withSecretKey(key).macAlgorithm(MacAlgorithm.HS256).build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithIssuer("tomato-live"));
        org.springframework.security.web.AuthenticationEntryPoint unauthorized = (req, res, ex) ->
                error(mapper, res, 401, "UNAUTHORIZED", "A valid bearer token is required");

        return http.csrf(csrf -> csrf.disable())
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth.dispatcherTypeMatchers(DispatcherType.ASYNC, DispatcherType.ERROR).permitAll()
                        .requestMatchers("/", "/health", "/docs", "/dashboard", "/dashboard/**",
                                "/swagger-ui/**", "/v3/api-docs/**",
                                "/api/eval/actors", "/api/payments/webhook", "/api/admin/token").permitAll()
                        .anyRequest().authenticated())
                .exceptionHandling(e -> e.authenticationEntryPoint(unauthorized))
                .oauth2ResourceServer(o -> o.jwt(j -> j.decoder(decoder)).authenticationEntryPoint(unauthorized))
                .addFilterAfter(new RateLimit(mapper, rate), BearerTokenAuthenticationFilter.class)
                .build();
    }

    private static void error(ObjectMapper mapper, HttpServletResponse response, int status,
                              String code, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        mapper.writeValue(response.getOutputStream(), Errors.body(code, message));
    }

    static class RateLimit extends OncePerRequestFilter {
        private record Window(long minute, int count) {}
        private final ConcurrentHashMap<String, Window> windows = new ConcurrentHashMap<>();
        private final ObjectMapper mapper;
        private final int rate;

        RateLimit(ObjectMapper mapper, int rate) {
            this.mapper = mapper;
            this.rate = rate;
        }

        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws IOException, ServletException {
            if (request.getRequestURI().startsWith("/api/")) {
                var auth = SecurityContextHolder.getContext().getAuthentication();
                String key = auth == null ? request.getRemoteAddr() + request.getRequestURI() : auth.getName();
                long seconds = Instant.now().getEpochSecond();
                long minute = seconds / 60;
                var window = windows.compute(key, (k, old) -> new Window(minute,
                        old == null || old.minute() != minute ? 1 : old.count() + 1));
                if (window.count() == 1 && windows.size() > 1024) {
                    windows.values().removeIf(w -> w.minute() < minute);
                }
                if (window.count() > rate) {
                    response.setHeader("Retry-After", String.valueOf(60 - seconds % 60));
                    error(mapper, response, 429, "RATE_LIMIT", "Try again next minute");
                    return;
                }
            }
            chain.doFilter(request, response);
        }
    }
}
