#ifndef ROBOT_CORE_ALL_H
#define ROBOT_CORE_ALL_H
#ifndef ROBOT_SERVICE_H
#define ROBOT_SERVICE_H
#include "robot.h"
#include "robot_types.h"
#include <string>
#include <mutex>
#include <atomic>
#include <thread>
#include <functional>
class RobotService {
public:
    using StateCallback = std::function<void(const ROBOT_STATE_PKG&)>;
    // resolved=false: 에러 발생(신규/코드 변경), resolved=true: 에러 해제(main_code가 0으로 복귀)
    using ErrorCallback = std::function<void(int mainCode, int subCode, const std::string& message, bool resolved)>;
    RobotService();
    ~RobotService();
    int connect(const std::string& ip = "192.168.58.2");
    int disconnect();
    bool isConnected() const { return m_connected; }
    int enable();
    int disable();
    int setMode(int mode);
    ROBOT_STATE_PKG getState();
    ROBOT_STATE_PKG getCachedState();
    int moveJ(const double joints[6], int tool, int user,
              float vel, float acc, float ovl, float blendT = -1.0f,
              uint8_t offsetFlag = 0, const double* offsetPos = nullptr);
    int moveL(const double descPos[6], int tool, int user,
              float vel, float acc, float ovl, float blendR = -1.0f,
              uint8_t search = 0, uint8_t offsetFlag = 0,
              const double* offsetPos = nullptr,
              int velAccParamMode = 0,
              int overSpeedStrategy = 0, int speedPercent = 10);
    int moveLWithJoints(const double joints[6], const double descPos[6],
                        int tool, int user, float vel, float acc, float ovl,
                        float blendR = -1.0f, uint8_t search = 0,
                        uint8_t offsetFlag = 0, const double* offsetPos = nullptr,
                        int velAccParamMode = 0, float oacc = 100.0f,
                        int overSpeedStrategy = 0, int speedPercent = 10);
    int relativeMoveJ(const double jointDeltas[6], int tool, int user,
                       float vel, float acc, float ovl, float blendT = -1.0f);
    int relativeMoveL(const double descPosDeltas[6], int tool, int user,
                       float vel, float acc, float ovl, float blendR = -1.0f);
    int pointsOffsetEnable(int flag, const double offsetPos[6]);
    int pointsOffsetDisable();
    int getCurToolCoord(double coord[6]);
    int getCurWObjCoord(double coord[6]);
    int getToolCoordWithID(int id, double coord[6], int& type, int& install, int& toolID, int& loadNo);
    int getWObjCoordWithID(int id, double coord[6], int& refFrame);
    int setToolCoord(int id, const double coord[6], int type, int install, int toolID, int loadNum);
    int setWObjCoord(int id, const double coord[6], int refFrame);
    int getTargetPayloadWithID(int id, double& weight, double cog[3]);
    int setLoadWeight(int loadNum, float weight);
    int setLoadCoord(int loadNum, const double coord[3]);
    int getSafetyStopState(uint8_t& si0State, uint8_t& si1State);
    int getDOState(uint8_t& doStateH, uint8_t& doStateL);
    int getToolDOState(uint8_t& doState);
    int stopMotion();
    int emergencyStop();
    int startJog(int ref, int nb, int dir, float vel, float acc, float maxDis);
    int stopJog(int ref);
    int immStopJog();
    int setToolPoint(int toolNum);
    int setUserPoint(int userNum);
    int setSpeed(float speed);
    int setCollisionDetection(bool enabled);
    int setWeldingCurrentRelation(double currentMin, double currentMax, double voltageMin, double voltageMax, int aoIndex);
    int setWeldingVoltageRelation(double weldVoltageMin, double weldVoltageMax, double voltageMin, double voltageMax, int aoIndex);
    int arcStart(int ioType, int arcNum, int timeout);
    int arcEnd(int ioType, int arcNum, int timeout);
    int setWeldingCurrent(int ioType, float current, int aoIndex, int blend);
    int setWeldingVoltage(int ioType, float voltage, int aoIndex, int blend);
    int setWeaveParams(int weaveNum, int weaveType, float freq, float range,
                       float leftRange, float rightRange,
                       float leftStayTime, float rightStayTime,
                       float circleRadio, float yawAngle, float rotAngle);
    int weaveStart(int weaveNum);
    int weaveEnd(int weaveNum);
    // v1.1.156: 스플라인 이동 (티칭점을 곡선으로 이어서 지나감)
    int newSplineStart(int type, int averageTime);
    int newSplinePoint(const double descPos[6], int tool, int user,
                       float vel, float acc, float ovl, float blendR, int lastFlag);
    int newSplineEnd();
    int wireSearchStart(int refPos, float searchVel, float searchDis,
                        int autoBackFlag, float autoBackVel, float autoBackDis,
                        int offsetFlag);
    int wireSearchEnd(int refPos, float searchVel, float searchDis,
                      int autoBackFlag, float autoBackVel, float autoBackDis,
                      int offsetFlag);
    int getForwardKin(const double joints[6], double descPos[6]);
    int getInverseKin(const double descPos[6], const double refJoints[6], double jointResult[6]);
    int moveC(const double jointsP[6], const double tcpP[6], int toolP, int userP, float velP,
              const double jointsT[6], const double tcpT[6], int toolT, int userT, float velT,
              float ovl, float blendR, float oacc = 100.0f, int velAccParamMode = 0);
    int getMotionDone(int* motionDone);
    int resetError();
    int setAspirated(int ioType, int airControl);
    // 아크 트래킹(아크 센싱 위빙 보정). SDK robot.h의 ArcWeldTraceControl 래퍼.
    // flag=0이면 끄기이며 나머지 인자는 무시된다 (v1.1.139).
    int arcWeldTraceControl(int flag, double delayTime,
                            int isLeftRight, double klr, double tStartLr, double stepMaxLr, double sumMaxLr,
                            int isUpLow, double kud, double tStartUd, double stepMaxUd, double sumMaxUd,
                            int axisSelect, int referenceType,
                            double referSampleStartUd, double referSampleCountUd, double referenceCurrent);
    int forwardWireFeed(int ioType, int wireFeed);
    int reverseWireFeed(int ioType, int wireFeed);
    // [v1.1.348] 수직 중간 조건 변경. 용접 MoveL 이 m_mutex 를 쥔 채 도는 동안 부르므로 잠금 없이 호출한다
    // (와이어 송급 1.1.126 과 같은 방식. SDK 는 호출마다 XmlRpc 클라이언트를 새로 만든다).
    int setWeldingCurrentNoLock(int ioType, float current, int aoIndex, int blend);
    int setWeldingVoltageNoLock(int ioType, float voltage, int aoIndex, int blend);
    int weaveOnlineSetParaNoLock(int weaveNum, int weaveType, double freq, double range,
                                 int leftStay, int rightStay, int circleRadio);
    bool readTcpNoLock(double out[6]);
    void setStateCallback(StateCallback callback);
    void setErrorCallback(ErrorCallback callback);
    void startStateMonitor(int intervalMs = 50);
    void stopStateMonitor();
    // 모니터 스레드가 정상적으로 빠져나왔는지. false면 SDK 호출 안에서 막혀
    // detach한 상태이므로, m_mutex를 잡는 호출(disconnect 등)을 더 하면 안 된다.
    bool monitorFinished() const { return m_monitorFinished.load(); }
    void setAutoReconnect(bool enabled) { m_autoReconnect = enabled; }
    bool isAutoReconnectEnabled() const { return m_autoReconnect; }
    using ReconnectCallback = std::function<void(bool connected, const std::string& ip)>;
    void setReconnectCallback(ReconnectCallback callback) { m_reconnectCallback = callback; }
private:
    FRRobot m_robot;
    std::atomic<bool> m_connected{false};
    std::mutex m_mutex;
    std::mutex m_stateCacheMutex;
    ROBOT_STATE_PKG m_cachedState{};
    std::string m_lastIp;
    std::atomic<bool> m_autoReconnect{true};
    std::atomic<int> m_reconnectAttempts{0};
    int m_currentReconnectDelayMs{3000};
    static const int BASE_RECONNECT_DELAY_MS = 3000;
    static const int MAX_RECONNECT_DELAY_MS = 60000;
    static constexpr double RECONNECT_BACKOFF_MULTIPLIER = 2.0;
    ReconnectCallback m_reconnectCallback;
    void resetReconnectBackoff();
    int getNextReconnectDelay();
    std::thread m_monitorThread;
    std::atomic<bool> m_monitorRunning{false};
    std::atomic<bool> m_monitorFinished{true};
    StateCallback m_stateCallback;
    ErrorCallback m_errorCallback;
    void monitorLoop(int intervalMs);
    bool checkConnection();
    bool tryReconnect();
    // [v1.1.326] 아크 트래킹 중 실제 TCP 기록. 번호가 바뀌면 이전 기록 스레드는 멈춘다
    std::atomic<int> m_traceLogGen{0};
    void startTraceLog();
    void stopTraceLog();
};
#endif
#ifndef HTTP_SERVER_H
#define HTTP_SERVER_H
#include <string>
#include <thread>
#include <atomic>
#include <memory>
class RobotService;
class DatabaseService;
class HttpServer {
public:
    HttpServer(RobotService& robotService, DatabaseService* dbService = nullptr);
    ~HttpServer();
    bool start(int port = 8080);
    void stop();
    bool isRunning() const { return m_running; }
    int getPort() const { return m_port; }
    void setWebRoot(const std::string& path);
    std::string getWebRoot() const { return m_webRoot; }
private:
    class Impl;
    std::unique_ptr<Impl> m_impl;
    RobotService& m_robotService;
    DatabaseService* m_dbService;
    std::thread m_serverThread;
    std::atomic<bool> m_running{false};
    int m_port{8080};
    std::string m_webRoot;
    class EmergencyServerImpl;
    std::unique_ptr<EmergencyServerImpl> m_emergencyImpl;
    std::thread m_emergencyServerThread;
    std::atomic<bool> m_emergencyRunning{false};
    void startEmergencyServer();
    void stopEmergencyServer();
};
#endif
#ifndef MANAGEMENT_DIALOG_H
#define MANAGEMENT_DIALOG_H
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <string>
#include <functional>
class ManagementDialog {
public:
    ManagementDialog();
    ~ManagementDialog();
    void show(HINSTANCE hInstance);
    void close();
    bool isVisible() const;
    void processMessages();
    void setRobotStatus(bool connected, const std::string& ip);
    void setHttpPort(int port);
    using Callback = std::function<void()>;
    void setRestartCoreCallback(Callback cb) { m_restartCoreCallback = cb; }
    void setExitCallback(Callback cb) { m_exitCallback = cb; }
private:
    HWND m_hwnd = nullptr;
    HINSTANCE m_hInstance = nullptr;
    HFONT m_hFont = nullptr;
    HBRUSH m_bgBrush = nullptr;
    bool m_robotConnected = false;
    std::string m_robotIp;
    int m_httpPort = 8080;
    bool m_httpRunning = false;
    bool m_dbRunning = false;
    bool m_frontRunning = false;
    bool m_gitInstalled = false;
    bool m_nodeInstalled = false;
    bool m_mariaInstalled = false;
    std::string m_gitVersion;
    std::string m_nodeVersion;
    std::string m_mariaVersion;
    std::string m_gitLatest;
    std::string m_nodeLatest;
    std::string m_mariaLatest;
    bool m_gitUpdateAvail = false;
    bool m_nodeUpdateAvail = false;
    bool m_mariaUpdateAvail = false;
    bool m_coreChecked = false;
    bool m_coreUpdateAvail = false;
    std::string m_coreVersion;
    std::string m_projectPath;
    Callback m_restartCoreCallback;
    Callback m_exitCallback;
    void createWindow();
    void createControls();
    void updateServiceStatus();
    void refreshInstallStatus();
    void updateButtonStates();
    void runHiddenCommand(const std::wstring& cmd, bool wait = true);
    std::string runWithProgress(const std::wstring& cmd, const std::wstring& statusText, int timeoutMs = 300000, bool capture = false);
    void handlePackageAction(int pkgId);
    void handleCoreUpdate();
    void refreshVersions();
    void doStartFrontend();
    void doStopFrontend();
    void doRestartFrontend();
    void toggleAutoStart();
    static bool checkMariaDBRunning();
    static bool checkPortListening(int port);
    static bool checkGitInstalled();
    static bool checkNodeInstalled();
    static bool checkMariaDBInstalled();
    static bool checkAutoStartEnabled();
    static bool checkCommandAvailable(const wchar_t* cmd);
    static std::string captureCommand(const std::wstring& cmd, int timeoutMs = 10000);
    static std::string normalizeVersion(const std::string& ver);
    static bool isNewerVersion(const std::string& installed, const std::string& latest);
    static std::wstring toWide(const std::string& s);
    static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    static ManagementDialog* s_instance;
};
#endif
#endif
// 인증은 robot-back(FastAPI)이 발급한 JWT(HS256)를 검증하는 방식으로 통일됨.
// robot-core는 더 이상 자체 로그인 세션을 갖지 않는다 (jwt_verify.h 참고).
#ifndef COMMAND_HANDLER_H
#define COMMAND_HANDLER_H
#include <nlohmann/json.hpp>
#include <string>
class RobotService;
using json = nlohmann::json;
class CommandHandler {
public:
    CommandHandler(RobotService& robotService);
    std::string handleCommand(const std::string& jsonRequest);
private:
    RobotService& m_robotService;
    json handleConnect(const json& params);
    json handleDisconnect(const json& params);
    json handleEnable(const json& params);
    json handleDisable(const json& params);
    json handleSetMode(const json& params);
    json handleGetState(const json& params);
    json handleMoveJ(const json& params);
    json handleMoveL(const json& params);
    json handleStop(const json& params);
    json handleEmergencyStop(const json& params);
    json handleSetSpeed(const json& params);
    json handleGetMotionDone(const json& params);
    json handleArcStart(const json& params);
    json handleArcEnd(const json& params);
    json handleSetWeldingCurrent(const json& params);
    json handleSetWeldingVoltage(const json& params);
    json handleSetWeaveParams(const json& params);
    json handleWeaveStart(const json& params);
    json handleWeaveEnd(const json& params);
    json handleWireSearchStart(const json& params);
    json handleWireSearchEnd(const json& params);
    json makeResponse(const std::string& status, int code,
                      const json& data = nullptr,
                      const std::string& message = "");
    json makeError(int code, const std::string& message);
    json makeSuccess(const json& data = nullptr);
};
#endif
#ifndef CONFIG_SERVICE_H
#define CONFIG_SERVICE_H
#include <string>
#include <map>
class ConfigService {
public:
    static ConfigService& instance();
    bool loadFromFile(const std::string& filePath = "");
    std::string get(const std::string& key, const std::string& defaultValue = "") const;
    int getInt(const std::string& key, int defaultValue = 0) const;
    std::string getDbHost() const;
    std::string getDbUser() const;
    std::string getDbPassword() const;
    std::string getDbName() const;
    unsigned int getDbPort() const;
    // robot-back(.env의 JWT_SECRET_KEY)과 반드시 동일한 값이어야 함
    std::string getJwtSecret() const;
private:
    ConfigService() = default;
    ConfigService(const ConfigService&) = delete;
    ConfigService& operator=(const ConfigService&) = delete;
    std::map<std::string, std::string> m_values;
    std::string getEnv(const std::string& envName) const;
    void parseLine(const std::string& line);
};
#endif
#ifndef DATABASE_SERVICE_H
#define DATABASE_SERVICE_H
#include <string>
#include <vector>
#include <mutex>
#include <memory>
#include <ctime>
#include <mysql.h>
#include <nlohmann/json.hpp>
using json = nlohmann::json;
struct TeachingJob {
    int id = 0;
    std::string name;
    std::string description;
    std::string status = "pending";
    int current_point_index = 0;
    int total_points = 0;
    std::string cell_type;
    int cell_id = 0;
    std::string cell_name;
    int width = 0;
    int height = 0;
    std::string created_at;
    std::string updated_at;
    std::string started_at;
    std::string completed_at;
};
struct TeachingPoint {
    int id = 0;
    int job_id = 0;
    std::string point_id;
    std::string name;
    int order = 0;
    double tcp_x = 0;
    double tcp_y = 0;
    double tcp_z = 0;
    double tcp_rx = 0;
    double tcp_ry = 0;
    double tcp_rz = 0;
    std::vector<double> joints;
    int tool_num = 0;
    int user_num = 0;
    double move_speed = 30.0;
    int vel_mode = 1;
    double weld_voltage = 0;
    double weld_current = 0;
    std::string weaving_type;
    json weave_params;
    double gap = 0;  // [v1.1.265] 갭(mm). teaching_points.gap
    bool is_saved = false;
    bool is_completed = false;
    std::string completed_at;
};
struct RobotSettings {
    int tool_num = 0;
    int user_num = 0;
    int default_vel = 20;
    int default_acc = 100;
    int default_ovl = 100;
    bool auto_clear_error = true;
    int min_weaving_distance = 50;
    bool collision_detection_enabled = true;
    std::string updated_at;
};
struct WeldingConfig {
    bool touch_sensing_enabled = true;
    double touch_speed = 10.0;
    double touch_distance = 100.0;
    double touch_offset_depth = 5.0;
    // [v1.1.232] 터치 결과 dz 에 더하는 Z 전용 여유값(mm). 기본 0 = 종전과 동일.
    // touch_offset_depth 는 X/Y 에만 붙고 Z 에는 안 붙는다. 그래서 용접 토치가
    // '와이어 끝이 모재에 닿던 높이'에 그대로 서고, CTWD 가 터치 당시 와이어
    // 길이에 끌려다녔다. 이 값을 올리면 토치만 그만큼 높이 서서 스틱아웃이 길어진다.
    // 설정 화면은 없다. welding_config 테이블에서 직접 바꾼다.
    double touch_offset_depth_z = 0.0;
    double touch_approach_angle = 20.0;
    double touch_sensing_velocity = 1.0;
    double touch_sensing_acceleration = 3.0;
    double touch_sensing_step_size = 5.0;
    double touch_sensing_retract_distance = 10.0;
    double touch_sensing_approach_offset = 100.0;
    double touch_sensing_home_retract_offset = 100.0;
    int arc_end_burnback_ms = 500;
    double touch_sensing_move_distance = 0.5;
    double touch_sensing_point_speed = 50.0;
    double touch_sensing_search_speed = 3.0;
    bool p1_touch_center = true;
    bool p1_touch_left = true;
    bool p1_touch_right = true;
    bool p1_touch_bottom = false;
    bool p2_touch_center = true;
    bool p2_touch_left = true;
    bool p2_touch_right = true;
    bool p3_touch_center = true;
    bool p3_touch_left = true;
    bool p3_touch_right = true;
    bool p3_touch_bottom = true;
    // [v1.1.243] 4파트 복귀로 P4/P10 은 다시 수평 시작점이다. Z 탐색 기본값을
    // 227 까지처럼 켠다(236 에서 끈 것을 되돌림).
    bool p4_touch_center = true;
    bool p4_touch_top = true;
    bool p4_touch_bottom = true;
    bool p4_touch_side = true;
    bool p5_touch_center = true;
    bool p5_touch_top = true;
    bool p5_touch_bottom = true;
    bool p5_touch_side = true;    // [v1.1.239] 수평 시작점 측면 Y (Base -Y)
    bool p6_touch_center = true;
    bool p6_touch_top = true;
    bool p6_touch_bottom = true;
    bool p7_touch_center = true;
    bool p7_touch_left = true;
    bool p7_touch_right = true;
    bool p8_touch_center = true;
    bool p8_touch_left = true;
    bool p8_touch_right = true;
    bool p9_touch_center = true;
    bool p9_touch_left = true;
    bool p9_touch_right = true;
    bool p9_touch_bottom = true;
    bool p10_touch_center = true;
    bool p10_touch_top = true;
    bool p10_touch_bottom = true;
    bool p10_touch_side = true;
    bool p11_touch_center = true;
    bool p11_touch_top = true;
    bool p11_touch_bottom = true;
    bool p11_touch_side = true;   // [v1.1.239] 수평 시작점 측면 Y (Base +Y)
    bool p12_touch_center = true;
    bool p12_touch_top = true;
    bool p12_touch_bottom = true;
    bool arc_tracking_enabled = false;
    bool arc_tracking_left_right = true;
    bool arc_tracking_up_down = true;
    double arc_tracking_klr = 0.06;
    double arc_tracking_kud = 0.06;
    double arc_tracking_step_max_lr = 5.0;
    double arc_tracking_step_max_ud = 5.0;
    double arc_tracking_sum_max_lr = 30.0;
    double arc_tracking_sum_max_ud = 30.0;
    // v1.1.139: SDK ArcWeldTraceControl에 필요하지만 그동안 어디에도 없던 인자들.
    // 현장에서 계수를 바꿔가며 튜닝해야 하므로 하드코딩하지 않고 DB 설정으로 둔다.
    double arc_tracking_delay_time = 0.0;        // 지연 시간(ms)
    double arc_tracking_t_start_lr = 5.0;        // 좌우 보정 개시 시점(cyc)
    double arc_tracking_t_start_ud = 5.0;        // 상하 보정 개시 시점(cyc)
    int    arc_tracking_axis_select = 0;         // 상하 기준 좌표: 0-위빙 1-툴 2-베이스
    int    arc_tracking_reference_type = 0;      // 기준 전류: 0-실측 피드백 1-고정값
    double arc_tracking_reference_current = 0.0; // reference_type=1일 때만 사용(mA)
    double arc_tracking_refer_sample_start_ud = 10.0; // 기준 전류 샘플링 시작(cyc)
    double arc_tracking_refer_sample_count_ud = 10.0; // 기준 전류 샘플 주기 수(cyc)
    // v1.1.156: 스플라인 이동(시험). 꺼져 있으면 기존 직선 이동 그대로.
    bool spline_move_enabled = false;
    int  spline_type = 1;          // 0-원호 전환, 1-주어진 점을 경로점으로
    int  spline_average_time = 2000; // 점 사이 평균 연결 시간(ms, 10~)
    std::string updated_at;
};
struct WeldingLog {
    int id = 0;
    int job_id = 0;
    std::string job_name;
    std::string user_id;
    std::string operation_type;
    std::string start_type = "start";
    std::string started_at;
    std::string completed_at;
    double total_distance_mm = 0;
    double cpm = 0;
    double expected_duration_sec = 0;
    double actual_duration_sec = 0;
    json segments;
    int total_points = 0;
    int completed_points = 0;
    double weld_voltage = 0;
    double weld_current = 0;
    std::string weaving_type;
    json weave_params;
    json points_snapshot;
    std::string result_status = "pending";
    std::string error_message;
    std::string created_at;
};
class DatabaseService {
public:
    DatabaseService();
    ~DatabaseService();
    bool connect(const std::string& host = "",
                 const std::string& user = "",
                 const std::string& password = "",
                 const std::string& database = "",
                 unsigned int port = 0);
    void disconnect();
    bool isConnected() const { return m_connected; }
    bool reconnect();
    std::vector<TeachingJob> getJobs(int limit = 100, int offset = 0);
    TeachingJob getJob(int id);
    int createJob(const TeachingJob& job);
    bool updateJob(const TeachingJob& job);
    bool deleteJob(int id);
    std::vector<TeachingPoint> getPoints(int jobId);
    TeachingPoint getPoint(int id);
    int createPoint(const TeachingPoint& point);
    bool updatePoint(const TeachingPoint& point);
    bool deletePoint(int id);
    bool savePoints(int jobId, const std::vector<TeachingPoint>& points);
    RobotSettings getRobotSettings();
    bool updateRobotSettings(const RobotSettings& settings);
    static json settingsToJson(const RobotSettings& settings);
    static RobotSettings jsonToSettings(const json& j);
    WeldingConfig getWeldingConfig();
    bool updateWeldingConfig(const WeldingConfig& config);
    static json weldingConfigToJson(const WeldingConfig& config);
    static WeldingConfig jsonToWeldingConfig(const json& j);
    json getWeldingPartOrder();
    bool updateWeldingPartOrder(const json& orderArray);
    std::vector<WeldingLog> getWeldingLogs(int limit = 100, int offset = 0, int jobId = -1,
                                           const std::string& fromDate = "", const std::string& toDate = "");
    int getWeldingLogsCount(int jobId = -1, const std::string& fromDate = "", const std::string& toDate = "");
    // [v1.1.292] 실제 용접 누적 작업 시간·횟수 (전체 / 이번 달)
    json getWeldingWorkSummary();
    WeldingLog getWeldingLog(int id);
    int createWeldingLog(const WeldingLog& log);
    bool updateWeldingLog(const WeldingLog& log);
    bool deleteWeldingLogs(const std::vector<int>& ids);
    static json weldingLogToJson(const WeldingLog& log);
    static WeldingLog jsonToWeldingLog(const json& j);
    std::string getLastError() const { return m_lastError; }
    bool logDebug(const std::string& source, const std::string& action, const std::string& details);
    json getDebugLogs(int limit = 100);
    bool clearDebugLogs();
    // [v1.1.343] 장비별 저장 값(app_state). 터치 보정값(touch_offset_last) 저장용
    bool getAppState(const std::string& key, std::string& value, std::string& updatedAt);
    bool setAppState(const std::string& key, const std::string& value);
    bool deleteAppState(const std::string& key);
    bool logApp(const std::string& level, const std::string& source, const std::string& page,
                const std::string& action, const std::string& message, const json& data = nullptr,
                double duration_ms = -1, const std::string& error_code = "", const std::string& error_stack = "");
    bool logAppBatch(const json& logs);
    json getAppLogs(int limit = 100, const std::string& level = "", const std::string& source = "");
    bool exportAppLogsTsv(int days, const std::string& path, long long& rows, std::string& err);
    bool ping(std::string& err);
    int logRobotErrorStart(int mainCode, int subCode, const std::string& message);
    bool closeRobotErrorEvent(int eventId);
    json getRobotErrorEvents(int limit = 50, int offset = 0, int days = 30);
    json getUsers();
    int createUser(const std::string& username, const std::string& password,
                   const std::string& name, const std::string& email, const std::string& role);
    bool updateUser(int userId, const json& data);
    bool deleteUser(int userId);
    json authenticateUser(const std::string& username, const std::string& password);
    static json jobToJson(const TeachingJob& job);
    static TeachingJob jsonToJob(const json& j);
    static json pointToJson(const TeachingPoint& point);
    static TeachingPoint jsonToPoint(const json& j);
private:
    MYSQL* m_conn = nullptr;
    bool m_connected = false;
    bool m_hasPointGap = false;  // [v1.1.265] teaching_points.gap 칼럼이 있는가
    void ensurePointGapColumn();
    void ensureAppStateTable();  // [v1.1.343]
    void ensureGapCheckMax8();  // [v1.1.388]
    std::mutex m_mutex;
    std::string m_lastError;
    std::string m_host;
    std::string m_user;
    std::string m_password;
    std::string m_database;
    unsigned int m_port;
    std::string escapeString(const std::string& str);
    std::string getCurrentTimestamp();
    std::string convertIso8601ToDatetime(const std::string& iso8601);
    bool executeQuery(const std::string& query);
    MYSQL_RES* executeSelect(const std::string& query);
};
#endif
#ifndef FILE_LOGGER_H
#define FILE_LOGGER_H
#include <string>
#include <fstream>
#include <mutex>
#include <ctime>
enum class LogLevel {
    LOG_DEBUG = 0,
    LOG_INFO  = 1,
    LOG_WARN  = 2,
    LOG_ERROR = 3,
    LOG_FATAL = 4
};
class FileLogger {
public:
    static FileLogger& instance();
    void init(const std::string& logDir = "",
              int maxFileSizeMB = 50,
              int maxDaysToKeep = 30,
              LogLevel minLevel = LogLevel::LOG_DEBUG);
    void log(LogLevel level, const std::string& component, const std::string& message);
    void debug(const std::string& component, const std::string& message);
    void info(const std::string& component, const std::string& message);
    void warn(const std::string& component, const std::string& message);
    void error(const std::string& component, const std::string& message);
    void fatal(const std::string& component, const std::string& message);
    void robotSdkError(const std::string& sdkFunction, int resultCode,
                       const std::string& detail = "");
    void shutdown();
    std::string getLogDir() const { return m_logDir; }
private:
    FileLogger() = default;
    ~FileLogger();
    FileLogger(const FileLogger&) = delete;
    FileLogger& operator=(const FileLogger&) = delete;
    void rotateIfNeeded();
    void cleanOldLogs();
    std::string currentDateString() const;
    std::string currentTimestamp() const;
    static const char* levelToString(LogLevel level);
    std::mutex m_mutex;
    std::ofstream m_file;
    std::string m_logDir;
    std::string m_currentDate;
    std::string m_currentFilePath;
    int m_maxFileSizeBytes = 50 * 1024 * 1024;
    int m_maxDaysToKeep = 30;
    LogLevel m_minLevel = LogLevel::LOG_DEBUG;
    bool m_initialized = false;
    int m_fileIndex = 0;
};
#define FLOG_DEBUG(component, msg) FileLogger::instance().debug(component, msg)
#define FLOG_INFO(component, msg)  FileLogger::instance().info(component, msg)
#define FLOG_WARN(component, msg)  FileLogger::instance().warn(component, msg)
#define FLOG_ERROR(component, msg) FileLogger::instance().error(component, msg)
#define FLOG_FATAL(component, msg) FileLogger::instance().fatal(component, msg)
#define FLOG_SDK_ERROR(func, code, detail) \
    FileLogger::instance().robotSdkError(func, code, detail)
#endif
#ifndef TRAY_ICON_H
#define TRAY_ICON_H
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <string>
#include <functional>
#include <atomic>
#include <thread>
#define ID_TRAY_ICON            1001
#define ID_TRAY_STATUS_ROBOT    2001
#define ID_TRAY_STATUS_MARIADB  2002
#define ID_TRAY_SVC_START       2010
#define ID_TRAY_SVC_STOP        2011
#define ID_TRAY_SVC_RESTART     2012
#define ID_TRAY_SVC_MONITOR     2013
#define ID_TRAY_SVC_FRONT_START   2014
#define ID_TRAY_SVC_FRONT_STOP    2015
#define ID_TRAY_SVC_FRONT_RESTART 2016
#define ID_TRAY_SVC_CORE_RESTART  2017
#define ID_TRAY_INST_ALL        2020
#define ID_TRAY_INST_UPDATE     2021
#define ID_TRAY_INST_GIT        2022
#define ID_TRAY_INST_NODE       2023
#define ID_TRAY_INST_PM2        2024
#define ID_TRAY_INST_MARIADB    2025
#define ID_TRAY_AUTO_ENABLE     2030
#define ID_TRAY_AUTO_DISABLE    2031
#define ID_TRAY_BROWSER         2040
#define ID_TRAY_RESTART         2041
#define ID_TRAY_EXIT            2042
#define ID_TRAY_MAINWINDOW      2043
#define WM_TRAYICON         (WM_USER + 1)
class TrayIcon {
public:
    using Callback = std::function<void()>;
    TrayIcon();
    ~TrayIcon();
    bool initialize(const std::string& tooltip);
    void shutdown();
    void setTooltip(const std::string& tooltip);
    void setConnectionStatus(bool connected, const std::string& robotIp = "");
    void setRestartCallback(Callback cb) { m_restartCallback = cb; }
    void setExitCallback(Callback cb) { m_exitCallback = cb; }
    void setShowWindowCallback(Callback cb) { m_showWindowCallback = cb; }
    bool isRunning() const { return m_running; }
    void processMessages();
private:
    static LRESULT CALLBACK WindowProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);
    void createContextMenu();
    void showContextMenu();
    void onMenuCommand(int cmdId);
    bool isMariaDBRunning();
    bool isAutoStartEnabled();
    bool isGitInstalled();
    bool isNodeInstalled();
    bool isPm2Installed();
    bool isMariaDBInstalled();
    void runCommand(const std::wstring& cmd, bool show = false, bool wait = true);
    void startServices();
    void stopServices();
    void restartServices();
    void pm2Monitor();
    void startFrontend();
    void stopFrontend();
    void restartFrontend();
    void restartCore();
    bool isFrontendRunning();
    bool isCoreRunning();
    void installAll();
    void gitPull();
    void installGit();
    void installNode();
    void installPm2();
    void installMariaDB();
    void enableAutoStart();
    void disableAutoStart();
    void showMainWindow();
    HWND m_hwnd;
    NOTIFYICONDATAW m_nid;
    HICON m_hIcon;
    std::atomic<bool> m_running;
    bool m_connected;
    std::string m_robotIp;
    std::string m_projectPath;
    Callback m_restartCallback;
    Callback m_exitCallback;
    Callback m_showWindowCallback;
    static TrayIcon* s_instance;
};
#endif
#endif
#ifndef ZMQ_SERVER_H
#define ZMQ_SERVER_H
#include <zmq.hpp>
#include <string>
#include <thread>
#include <atomic>
#include <functional>
#include <memory>
class RobotService;
class ZmqServer {
public:
    ZmqServer(RobotService& robotService);
    ~ZmqServer();
    bool start(int cmdPort = 5555, int pubPort = 5556);
    void stop();
    bool isRunning() const { return m_running; }
    void publishState(const std::string& stateJson);
private:
    RobotService& m_robotService;
    std::unique_ptr<zmq::context_t> m_context;
    std::unique_ptr<zmq::socket_t> m_repSocket;
    std::unique_ptr<zmq::socket_t> m_pubSocket;
    std::thread m_cmdThread;
    std::atomic<bool> m_running{false};
    void commandLoop();
    std::string handleCommand(const std::string& request);
};
#endif
#ifndef HTTP_ROUTES_H
#define HTTP_ROUTES_H
#include "httplib.h"
#include <nlohmann/json.hpp>
#include <string>
class RobotService;
class DatabaseService;
namespace HttpRouteHelpers {
    void setCorsHeaders(httplib::Response& res);
    std::string makeSuccessResponse(const std::string& data = "null");
    std::string makeErrorResponse(int code, const std::string& message);
    nlohmann::json makeStatusResponse(int statusCode, const nlohmann::json& data = nullptr);
}
void registerRobotRoutes(
    httplib::Server& server,
    RobotService& robotService,
    int& port
);
void registerWeldingRoutes(
    httplib::Server& server,
    RobotService& robotService,
    DatabaseService* dbService
);
void registerTeachingRoutes(
    httplib::Server& server,
    RobotService& robotService,
    DatabaseService* dbService
);
void registerSdkRoutes(
    httplib::Server& server,
    RobotService& robotService,
    DatabaseService* dbService
);
void registerSdkMotionRoutes(
    httplib::Server& server,
    RobotService& robotService,
    DatabaseService* dbService
);
void registerWeldingBatchRoutes(
    httplib::Server& server,
    RobotService& robotService,
    DatabaseService* dbService
);
void requestBatchStop();
void resetBatchStop();
bool isBatchStopped();
void registerSystemRoutes(
    httplib::Server& server,
    DatabaseService* dbService
);
void registerUpdaterRoutes(
    httplib::Server& server,
    RobotService& robotService
);
#endif
#ifndef ERROR_RECOVERY_H
#define ERROR_RECOVERY_H
#include <string>
#include <functional>
#include <atomic>
#include <chrono>
class DatabaseService;
class SafeShutdownManager {
public:
    explicit SafeShutdownManager(RobotService& robotService);
    void emergencyWeldingShutdown();
    void setWeldingActive(bool active) { m_weldingActive = active; }
    bool isWeldingActive() const { return m_weldingActive; }
private:
    RobotService& m_robotService;
    std::atomic<bool> m_weldingActive{false};
};
class ReconnectBackoff {
public:
    ReconnectBackoff(int baseMs = 3000, int maxMs = 60000, double multiplier = 2.0);
    int getNextDelay();
    void reset();
    int attempts() const { return m_attempts; }
private:
    int m_baseMs;
    int m_maxMs;
    double m_multiplier;
    int m_attempts{0};
};
namespace ProcessStability {
    void installCrashHandlers(SafeShutdownManager* shutdownMgr);
    void uninstallCrashHandlers();
}
#endif
#ifndef MANAGEMENT_DIALOG_INTERNAL_H
#define MANAGEMENT_DIALOG_INTERNAL_H
#ifdef _WIN32
#include <shellapi.h>
#include <commctrl.h>
#include <iostream>
#include <sstream>
#include <vector>
#include <thread>
#include <atomic>
extern RobotService* g_robotService;
extern HttpServer* g_httpServer;
extern int g_httpPort;
extern std::string g_robotIp;
extern bool g_packagedMode;
enum {
    IDC_STATUS_HTTP = 1001,
    IDC_STATUS_SDK,
    IDC_STATUS_DB,
    IDC_STATUS_FRONT,
    IDC_HTTP_INFO,
    IDC_SDK_INFO,
    IDC_DB_INFO,
    IDC_FRONT_INFO,
    IDC_GIT_LABEL = 1010,
    IDC_NODE_LABEL,
    IDC_MARIA_LABEL,
    IDC_CORE_LABEL,
    IDC_BTN_GIT = 1030,
    IDC_BTN_NODE,
    IDC_BTN_MARIA,
    IDC_BTN_CORE_UPDATE,
    IDC_BTN_REFRESH = 1100,
    IDC_BTN_FRONT_START,
    IDC_BTN_FRONT_STOP,
    IDC_BTN_FRONT_RESTART,
    IDC_BTN_CORE_RESTART,
    IDC_BTN_BROWSER,
    IDC_CHK_AUTOSTART,
    IDC_CHK_AUTO_RECONNECT,
    IDC_BTN_CLOSE,
    IDC_BTN_EXIT,
};
#define TIMER_REFRESH 1
static inline HWND mkCtrl(HWND parent, LPCWSTR cls, LPCWSTR text, DWORD style,
                    int x, int y, int w, int h, int id, HFONT font) {
    HWND hwnd = CreateWindowW(cls, text, WS_CHILD | WS_VISIBLE | style,
                               x, y, w, h, parent, (HMENU)(intptr_t)id,
                               GetModuleHandle(NULL), nullptr);
    if (font) SendMessage(hwnd, WM_SETFONT, (WPARAM)font, TRUE);
    return hwnd;
}
#endif
#endif
#endif
