FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY pom.xml .
COPY src ./src
RUN mvn -B -ntp package

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /build/target/tomato-live-1.0.0.jar /app/tomato.jar
USER 10001
EXPOSE 8080
ENTRYPOINT ["java","-XX:MaxRAMPercentage=48","-XX:ActiveProcessorCount=2","-XX:TieredStopAtLevel=1","-jar","tomato.jar"]
